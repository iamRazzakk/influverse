/**
 * Real-time chat, end to end: REST send → Redis emitter → socket.io (Redis adapter) → both participants.
 *
 * Needs a local MongoDB + Redis (no replica set needed: chat uses no transactions). Skipped when they
 * are not reachable, so CI without services stays green. Uses its own database, dropped afterwards.
 *
 *   SOCKET_TEST_DATABASE_URL (default mongodb://127.0.0.1:27017/influverse_socket_test)
 */
import http from "http";
import { AddressInfo } from "net";
import mongoose from "mongoose";
import request from "supertest";
import { io as connectClient, Socket as ClientSocket } from "socket.io-client";
import app from "../src/app";
import { initSocket, closeSocket } from "../src/socket";
import { closeSocketEmitter } from "../src/socket/emitter";
import { closeQueues } from "../src/queues";
import { closeRedis, pingRedis } from "../src/config/redis.config";
import { SessionService } from "../src/app/modules/auth/session.service";
import { User } from "../src/app/modules/user/user.model";
import { Conversation } from "../src/app/modules/conversation/conversation.model";

jest.setTimeout(30_000);

const DB_URL = process.env.SOCKET_TEST_DATABASE_URL || "mongodb://127.0.0.1:27017/influverse_socket_test";
const WEBSITE_ORIGIN = "http://localhost:3000"; // whitelisted in tests/setup-env.ts

type Party = { id: string; token: string; socket?: ClientSocket };

let server: http.Server;
let baseUrl = "";
let available = false;
let conversationId = "";
const brand: Party = { id: "", token: "" };
const creator: Party = { id: "", token: "" };

const meta = { ip: "127.0.0.1", userAgent: "jest", deviceLabel: "jest" };

const makeUser = async (role: "brand" | "creator") => {
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const user = await User.create({
    code: `TST-${role}-${stamp}`,
    email: `${role}-${stamp}@socket-test.local`,
    passwordHash: "x",
    role,
    name: `Test ${role}`,
  });
  const { accessToken } = await SessionService.createSession("user", user, { rememberMe: false, meta: meta as any });
  return { id: String(user._id), token: accessToken };
};

/** Same handshake the website does: POST /auth/socket-ticket, then `io(url, { auth: { ticket } })`. */
const connect = async (party: Party, transports: ("websocket" | "polling")[] = ["websocket"]) => {
  const res = await request(app).post("/api/v1/auth/socket-ticket").set("Authorization", `Bearer ${party.token}`);
  expect(res.status).toBe(200);
  const socket = connectClient(baseUrl, {
    auth: { ticket: res.body.data.ticket },
    transports,
    extraHeaders: { Origin: WEBSITE_ORIGIN },
    reconnection: false,
    forceNew: true,
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", (err) => reject(err));
  });
  return socket;
};

const waitFor = <T>(socket: ClientSocket, event: string, match: (payload: T) => boolean = () => true, ms = 5_000) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, listener);
      reject(new Error(`timed out waiting for "${event}"`));
    }, ms);
    const listener = (payload: T) => {
      if (!match(payload)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(payload);
    };
    socket.on(event, listener);
  });

const send = (from: Party, text: string) =>
  request(app)
    .post(`/api/v1/conversations/${conversationId}/messages`)
    .set("Authorization", `Bearer ${from.token}`)
    .send({ text, clientMsgId: `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });

beforeAll(async () => {
  try {
    await mongoose.connect(DB_URL, { serverSelectionTimeoutMS: 3_000, family: 4 });
    available = await pingRedis();
  } catch {
    available = false;
  }
  if (!available) {
    console.warn("socket-chat.test: MongoDB / Redis not reachable — skipping");
    return;
  }

  server = http.createServer(app);
  initSocket(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  Object.assign(brand, await makeUser("brand"));
  Object.assign(creator, await makeUser("creator"));
  const conversation = await Conversation.create({ kind: "direct", brandId: brand.id, creatorId: creator.id });
  conversationId = String(conversation._id);
});

afterAll(async () => {
  brand.socket?.disconnect();
  creator.socket?.disconnect();
  if (available) {
    await closeSocket(); // also closes the http server
    await mongoose.connection.db?.dropDatabase();
  }
  await closeSocketEmitter();
  await closeQueues();
  await closeRedis();
  await mongoose.disconnect();
});

const itLive = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (!available) return;
    await fn();
  });

describe("chat over socket.io (brand ↔ creator)", () => {
  itLive("both users connect with a socket ticket", async () => {
    brand.socket = await connect(brand);
    creator.socket = await connect(creator);
    expect(brand.socket.connected).toBe(true);
    expect(creator.socket.connected).toBe(true);
  });

  itLive("brand → creator: creator gets message:new + chat:unread, brand gets its own echo", async () => {
    const text = `hello creator ${Date.now()}`;
    const isMine = (p: any) => p.message?.text === text;
    const creatorGets = waitFor<any>(creator.socket!, "message:new", isMine);
    const brandEcho = waitFor<any>(brand.socket!, "message:new", isMine);
    const unread = waitFor<any>(creator.socket!, "chat:unread");

    const res = await send(brand, text);
    expect(res.status).toBe(201);

    const received = await creatorGets;
    expect(received.conversationId).toBe(conversationId);
    expect(received.message.senderId).toBe(brand.id);
    expect(received.conversation.unread).toBe(1);
    expect((await brandEcho).conversation.unread).toBe(0);
    expect((await unread).total).toBe(1);
  });

  itLive("creator → brand: brand gets message:new + chat:unread", async () => {
    const text = `hello brand ${Date.now()}`;
    const brandGets = waitFor<any>(brand.socket!, "message:new", (p) => p.message?.text === text);
    const unread = waitFor<any>(brand.socket!, "chat:unread");

    const res = await send(creator, text);
    expect(res.status).toBe(201);

    const received = await brandGets;
    expect(received.message.senderId).toBe(creator.id);
    expect(received.conversation.unread).toBe(1);
    expect((await unread).total).toBe(1);
  });

  itLive("reading a thread pushes conversation:read to the other side", async () => {
    const read = waitFor<any>(creator.socket!, "conversation:read", (p) => p.conversationId === conversationId);
    const res = await request(app)
      .post(`/api/v1/conversations/${conversationId}/read`)
      .set("Authorization", `Bearer ${brand.token}`);
    expect(res.status).toBeLessThan(300);
    expect((await read).readerId).toBe(brand.id);
  });

  itLive("a third user never receives the thread's messages", async () => {
    const outsider: Party = await makeUser("creator");
    outsider.socket = await connect(outsider);
    let leaked = false;
    outsider.socket.on("message:new", () => (leaked = true));

    const text = `private ${Date.now()}`;
    const creatorGets = waitFor<any>(creator.socket!, "message:new", (p) => p.message?.text === text);
    expect((await send(brand, text)).status).toBe(201);
    await creatorGets;
    await new Promise((r) => setTimeout(r, 300));
    expect(leaked).toBe(false);
    outsider.socket.disconnect();
  });

  itLive("long-polling fallback (proxies without websocket) also delivers messages", async () => {
    const polling = await connect(creator, ["polling"]);
    const text = `via polling ${Date.now()}`;
    const got = waitFor<any>(polling, "message:new", (p) => p.message?.text === text);
    expect((await send(brand, text)).status).toBe(201);
    expect((await got).message.text).toBe(text);
    polling.disconnect();
  });

  itLive("handshake without a ticket is refused", async () => {
    const socket = connectClient(baseUrl, { transports: ["websocket"], reconnection: false, forceNew: true });
    const err = await new Promise<Error>((resolve) => socket.once("connect_error", resolve));
    expect(err.message).toBe("UNAUTHORIZED");
    socket.disconnect();
  });
});
