/**
 * Creator payouts wait PAYOUT_HOLD_DAYS (7) after approval; a daily cron in US Eastern time sends
 * what is due, and an admin can "Release now". Stripe is mocked. Needs a local MongoDB + Redis
 * (live tests skipped otherwise); uses its own database, dropped afterwards.
 */
const transfersCreate = jest.fn();
jest.mock("../src/config/stripe", () => ({
  getStripe: () => ({
    transfers: { create: transfersCreate },
    balance: { retrieve: jest.fn().mockResolvedValue({ available: [], livemode: false }) },
  }),
}));

import mongoose, { Types } from "mongoose";
import request from "supertest";
import parser from "cron-parser";
import app from "../src/app";
import config from "../src/config";
import { closeRedis, pingRedis } from "../src/config/redis.config";
import { closeQueues } from "../src/queues";
import { closeSocketEmitter } from "../src/socket/emitter";
import { SessionService } from "../src/app/modules/auth/session.service";
import { Admin } from "../src/app/modules/admin/admin.model";
import { PERMISSION } from "../src/app/modules/admin/admin.constant";
import { AuditLog } from "../src/app/modules/audit/audit.model";
import { CreatorProfile } from "../src/app/modules/creator/creator.model";
import { Payout } from "../src/app/modules/payout/payout.model";
import { PayoutService } from "../src/app/modules/payout/payout.service";

jest.setTimeout(30_000);

const DB_URL = process.env.PAYOUT_TEST_DATABASE_URL || "mongodb://127.0.0.1:27017/influverse_payout_test";
const DAY = 24 * 3600_000;
const meta = { ip: "127.0.0.1", userAgent: "jest", deviceLabel: "jest" } as any;

let available = false;
let seq = 0;

const makeCreator = async (ready: boolean) => {
  const userId = new Types.ObjectId();
  await CreatorProfile.create({
    userId,
    ...(ready && { stripeConnect: { accountId: `acct_test_${userId}`, payoutsEnabled: true } }),
  });
  return userId;
};

const makePayout = async (creatorId: Types.ObjectId, releaseAt: Date | undefined, extra: Record<string, unknown> = {}) => {
  seq += 1;
  const payout = await Payout.create({
    code: `PAY-T${Date.now()}${seq}`,
    orderId: new Types.ObjectId(),
    orderCode: `ORD-T${seq}`,
    creatorId,
    brandId: new Types.ObjectId(),
    title: `Campaign ${seq}`,
    amountCents: 10_000,
    ...(releaseAt && { releaseAt }),
    ...extra,
  });
  return String(payout._id);
};

const makeAdmin = async (permissions?: string[]) => {
  seq += 1;
  const admin = await Admin.create({
    code: `ADM-P${Date.now()}${seq}`,
    email: `payout-admin${seq}-${Date.now()}@test.local`,
    name: "Payout Admin",
    role: "admin",
    status: "active",
    ...(permissions && { permissions }),
  });
  const { accessToken } = await SessionService.createSession("admin", admin, { rememberMe: false, meta });
  return { id: String(admin._id), token: accessToken };
};

const statusOf = async (id: string) => (await Payout.findById(id).lean())!;

beforeAll(async () => {
  try {
    await mongoose.connect(DB_URL, { serverSelectionTimeoutMS: 3_000, family: 4 });
    available = await pingRedis();
  } catch {
    available = false;
  }
  if (!available) console.warn("payout-hold.test: MongoDB / Redis not reachable — live tests skipped");
});

beforeEach(() => {
  transfersCreate.mockReset();
  transfersCreate.mockImplementation(async () => ({ id: `tr_${Math.random().toString(36).slice(2)}` }));
});

afterAll(async () => {
  if (available) await mongoose.connection.db?.dropDatabase();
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

describe("hold settings", () => {
  it("defaults: 7 days, daily 09:00 America/New_York", () => {
    expect(config.payouts.holdDays).toBe(7);
    expect(config.payouts.releaseCron).toBe("0 9 * * *");
    expect(config.payouts.releaseTz).toBe("America/New_York");
  });

  it("holdUntil = approval + 7 days", () => {
    const approved = new Date("2026-12-01T15:00:00Z");
    expect(PayoutService.holdUntil(approved).toISOString()).toBe("2026-12-08T15:00:00.000Z");
  });

  it("the cron fires at 09:00 New York time in winter and in summer (daylight saving)", () => {
    const winter = parser.parseExpression(config.payouts.releaseCron, {
      tz: config.payouts.releaseTz,
      currentDate: new Date("2026-12-01T12:00:00Z"),
    });
    expect(winter.next().toDate().toISOString()).toBe("2026-12-01T14:00:00.000Z"); // 09:00 EST = 14:00 UTC
    const summer = parser.parseExpression(config.payouts.releaseCron, {
      tz: config.payouts.releaseTz,
      currentDate: new Date("2026-07-01T12:00:00Z"),
    });
    expect(summer.next().toDate().toISOString()).toBe("2026-07-01T13:00:00.000Z"); // 09:00 EDT = 13:00 UTC
  });
});

describe("BullMQ scheduler", () => {
  itLive("upsertJobScheduler with the cron + tz schedules the next run at 09:00 New York", async () => {
    const { Queue } = await import("bullmq");
    const { createRedisConnection } = await import("../src/config/redis.config");
    const connection = createRedisConnection("payout-test");
    const queue = new Queue(`payout-release-test-${Date.now()}`, { connection });
    try {
      await queue.upsertJobScheduler(
        "payout-release",
        { pattern: config.payouts.releaseCron, tz: config.payouts.releaseTz },
        { name: "payout-release" },
      );
      const scheduler = await queue.getJobScheduler("payout-release");
      expect(scheduler?.tz).toBe("America/New_York");
      const next = new Date(Number(scheduler?.next));
      const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false }).format(next);
      expect(Number(nyHour)).toBe(9);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
      await connection.quit();
    }
  });
});

describe("payout hold", () => {
  itLive("a held payout is never sent, whoever calls sendPayout / sweep", async () => {
    const creator = await makeCreator(true);
    const id = await makePayout(creator, new Date(Date.now() + 7 * DAY));

    await PayoutService.sendPayout(id);
    await PayoutService.sweep();
    await PayoutService.processPendingForCreator(String(creator));

    expect(transfersCreate).not.toHaveBeenCalled();
    expect((await statusOf(id)).status).toBe("pending");
  });

  itLive("the release job sends payouts whose hold is over, and only those", async () => {
    const creator = await makeCreator(true);
    const due = await makePayout(creator, new Date(Date.now() - 60_000));
    const legacy = await makePayout(creator, undefined); // created before the hold existed
    const held = await makePayout(creator, new Date(Date.now() + 3 * DAY));

    const sent = await PayoutService.releaseDue();

    expect(sent).toBeGreaterThanOrEqual(2);
    expect((await statusOf(due)).status).toBe("paid");
    expect((await statusOf(legacy)).status).toBe("paid");
    expect((await statusOf(held)).status).toBe("pending");
    const destinations = transfersCreate.mock.calls.map(([params]) => params.metadata.payoutId);
    expect(destinations).not.toContain(held);
  });

  itLive("a due payout waits when the creator has no payout account yet", async () => {
    const creator = await makeCreator(false);
    const id = await makePayout(creator, new Date(Date.now() - 60_000));
    await PayoutService.releaseDue();
    expect((await statusOf(id)).status).toBe("pending");
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  itLive("the 10-minute sweep no longer sends first-time pending payouts", async () => {
    const creator = await makeCreator(true);
    const id = await makePayout(creator, new Date(Date.now() - 60_000));
    await PayoutService.sweep();
    expect((await statusOf(id)).status).toBe("pending");
    expect(transfersCreate).not.toHaveBeenCalled();
  });
});

describe("admin Release now", () => {
  itLive("sends a held payout right away and writes an audit log", async () => {
    const admin = await makeAdmin();
    const creator = await makeCreator(true);
    const id = await makePayout(creator, new Date(Date.now() + 6 * DAY));

    const res = await request(app)
      .post(`/api/v1/admin/transactions/payouts/${id}/release`)
      .set("Authorization", `Bearer ${admin.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("paid");
    expect(transfersCreate).toHaveBeenCalledTimes(1);
    const row = await statusOf(id);
    expect(row.status).toBe("paid");
    expect(String(row.releasedEarly?.adminId)).toBe(admin.id);
    expect(await AuditLog.exists({ action: "payout.release_early", targetId: id })).toBeTruthy();
  });

  itLive("creator without payout account: released, then waits for their setup", async () => {
    const admin = await makeAdmin();
    const creator = await makeCreator(false);
    const id = await makePayout(creator, new Date(Date.now() + 6 * DAY));
    const res = await request(app)
      .post(`/api/v1/admin/transactions/payouts/${id}/release`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("pending");
    expect(res.body.message).toMatch(/payout setup/);
    expect((await statusOf(id)).releaseAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  itLive("refuses paid and failed payouts (failed ones use Retry)", async () => {
    const admin = await makeAdmin();
    const creator = await makeCreator(true);
    const paid = await makePayout(creator, undefined, { status: "paid" });
    const failed = await makePayout(creator, undefined, { status: "failed" });
    const post = (id: string) =>
      request(app).post(`/api/v1/admin/transactions/payouts/${id}/release`).set("Authorization", `Bearer ${admin.token}`);
    expect((await post(paid)).status).toBe(409);
    const f = await post(failed);
    expect(f.status).toBe(409);
    expect(f.body.message).toMatch(/Retry/);
    expect(transfersCreate).not.toHaveBeenCalled();
  });

  itLive("needs the payout permission (transactions.retry_payout)", async () => {
    const viewer = await makeAdmin([PERMISSION.transactionsView]);
    const creator = await makeCreator(true);
    const id = await makePayout(creator, new Date(Date.now() + 6 * DAY));
    const res = await request(app)
      .post(`/api/v1/admin/transactions/payouts/${id}/release`)
      .set("Authorization", `Bearer ${viewer.token}`);
    expect(res.status).toBe(403);
    expect((await statusOf(id)).status).toBe("pending");
  });

  itLive("admin payout list shows the hold date", async () => {
    const admin = await makeAdmin();
    const creator = await makeCreator(true);
    const id = await makePayout(creator, new Date(Date.now() + 5 * DAY));
    const code = (await statusOf(id)).code;
    const res = await request(app)
      .get(`/api/v1/admin/transactions?tab=payouts&q=${code}`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.items[0].releaseAt).toBeTruthy();
  });
});
