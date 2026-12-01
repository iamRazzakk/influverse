import { Emitter } from "@socket.io/redis-emitter";
import type Redis from "ioredis";
import { createRedisConnection } from "../config/redis.config";
import { rooms } from "./rooms";

/**
 * Redis emitter — works from both the api and worker processes (the worker has no socket server).
 * Never `io.emit()` (to everyone) — every emit targets a room (audit #8).
 */
let emitter: Emitter | null = null;
let emitterRedis: Redis | null = null;

const getEmitter = (): Emitter => {
  if (!emitter) {
    emitterRedis = createRedisConnection("socket-emitter");
    emitter = new Emitter(emitterRedis);
  }
  return emitter;
};

/** Closes the emitter's Redis connection (shutdown / tests). Safe to call when it was never used. */
export const closeSocketEmitter = async (): Promise<void> => {
  const client = emitterRedis;
  emitter = null;
  emitterRedis = null;
  await client?.quit().catch(() => client.disconnect());
};

export const socketEmit = {
  toUser: (userId: string, event: string, payload: unknown) =>
    getEmitter().to(rooms.user(userId)).emit(event, payload),

  toAdmin: (adminId: string, event: string, payload: unknown) =>
    getEmitter().to(rooms.admin(adminId)).emit(event, payload),

  toAdmins: (event: string, payload: unknown) => getEmitter().to(rooms.admins).emit(event, payload),

  toConversation: (conversationId: string, event: string, payload: unknown) =>
    getEmitter().to(rooms.conversation(conversationId)).emit(event, payload),

  /**
   * Drops an admin's open sockets (every api instance). Their dashboard reconnects and joins only
   * the rooms its new permissions allow — used after an access change.
   */
  disconnectAdmin: (adminId: string) => getEmitter().in(rooms.admin(adminId)).disconnectSockets(),
};
