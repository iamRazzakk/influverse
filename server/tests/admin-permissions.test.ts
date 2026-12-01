/**
 * Per-admin page access (Team page): a super admin picks which pages / actions an admin gets, and the
 * API enforces it on every request. Needs a local MongoDB + Redis (skipped otherwise); uses its own
 * database, dropped afterwards.
 */
import mongoose from "mongoose";
import request from "supertest";
import app from "../src/app";
import { closeRedis, pingRedis } from "../src/config/redis.config";
import { closeQueues } from "../src/queues";
import { closeSocketEmitter } from "../src/socket/emitter";
import { SessionService } from "../src/app/modules/auth/session.service";
import { Admin } from "../src/app/modules/admin/admin.model";
import { effectivePermissions, GRANTABLE_PERMISSIONS, hasPermission, PERMISSION } from "../src/app/modules/admin/admin.constant";
import { toAdminDto } from "../src/app/modules/admin/admin.dto";

jest.setTimeout(30_000);

const DB_URL = process.env.PERMISSION_TEST_DATABASE_URL || "mongodb://127.0.0.1:27017/influverse_permission_test";
const meta = { ip: "127.0.0.1", userAgent: "jest", deviceLabel: "jest" } as any;

let available = false;
let seq = 0;

const makeAdmin = async (role: "super_admin" | "admin" | "moderator", permissions?: string[]) => {
  seq += 1;
  const admin = await Admin.create({
    code: `ADM-T${Date.now()}${seq}`,
    email: `admin${seq}-${Date.now()}@perm-test.local`,
    name: "Same Name",
    role,
    status: "active",
    ...(permissions && { permissions }),
  });
  const { accessToken } = await SessionService.createSession("admin", admin, { rememberMe: false, meta });
  return { id: String(admin._id), code: admin.code, token: accessToken };
};

const as = (token: string) => ({
  get: (url: string) => request(app).get(url).set("Authorization", `Bearer ${token}`),
  patch: (url: string, body: object) => request(app).patch(url).set("Authorization", `Bearer ${token}`).send(body),
  post: (url: string, body: object) => request(app).post(url).set("Authorization", `Bearer ${token}`).send(body),
});

beforeAll(async () => {
  try {
    await mongoose.connect(DB_URL, { serverSelectionTimeoutMS: 3_000, family: 4 });
    available = await pingRedis();
  } catch {
    available = false;
  }
  if (!available) console.warn("admin-permissions.test: MongoDB / Redis not reachable — live tests skipped");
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

describe("permission rules (pure)", () => {
  it("super admin always has everything, even with a custom list", () => {
    expect(effectivePermissions("super_admin", [])).toEqual(Object.values(PERMISSION));
    expect(hasPermission("super_admin", PERMISSION.teamManage, [])).toBe(true);
  });

  it("no custom list → role defaults", () => {
    expect(hasPermission("moderator", PERMISSION.usersView, null)).toBe(true);
    expect(hasPermission("moderator", PERMISSION.cmsManage, null)).toBe(false);
  });

  it("custom list → exactly that list (can add and remove pages)", () => {
    const custom = [PERMISSION.cmsManage];
    expect(hasPermission("moderator", PERMISSION.cmsManage, custom)).toBe(true);
    expect(hasPermission("moderator", PERMISSION.usersView, custom)).toBe(false);
    expect(effectivePermissions("admin", [])).toEqual([]);
  });

  it("team.manage can never come from a custom list", () => {
    expect(GRANTABLE_PERMISSIONS).not.toContain(PERMISSION.teamManage);
    expect(hasPermission("admin", PERMISSION.teamManage, [PERMISSION.teamManage])).toBe(false);
    expect(effectivePermissions("admin", [PERMISSION.teamManage, "bogus"])).toEqual([]);
  });

  it("dto shows effective permissions and whether they are custom", () => {
    const dto = toAdminDto({ _id: "x", role: "moderator", permissions: [PERMISSION.ordersView] });
    expect(dto.permissions).toEqual([PERMISSION.ordersView]);
    expect(dto.customPermissions).toBe(true);
    expect(toAdminDto({ _id: "y", role: "moderator" }).customPermissions).toBe(false);
  });
});

describe("per-admin access over the API", () => {
  itLive("an admin only reaches the pages they were given", async () => {
    const limited = await makeAdmin("moderator", [PERMISSION.ordersView]);
    expect((await as(limited.token).get("/api/v1/admin/orders")).status).toBe(200);

    const users = await as(limited.token).get("/api/v1/admin/users");
    expect(users.status).toBe(403);
    expect(users.body.message).toMatch(/users\.view/);
    expect((await as(limited.token).get("/api/v1/admin/team")).status).toBe(403);
  });

  itLive("/admin/auth/me returns the effective permissions and the unique code", async () => {
    const limited = await makeAdmin("admin", [PERMISSION.cmsManage, PERMISSION.ordersView]);
    const me = await as(limited.token).get("/api/v1/admin/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.data.permissions.sort()).toEqual([PERMISSION.cmsManage, PERMISSION.ordersView].sort());
    expect(me.body.data.customPermissions).toBe(true);
    expect(me.body.data.code).toBe(limited.code);
  });

  itLive("super admin grants and removes a page; it applies on the very next request", async () => {
    const boss = await makeAdmin("super_admin");
    const target = await makeAdmin("moderator", [PERMISSION.ordersView]);
    expect((await as(target.token).get("/api/v1/admin/users")).status).toBe(403);

    const grant = await as(boss.token).patch(`/api/v1/admin/team/${target.id}`, {
      permissions: [PERMISSION.ordersView, PERMISSION.usersView],
    });
    expect(grant.status).toBe(200);
    expect(grant.body.data.permissions).toContain(PERMISSION.usersView);
    expect((await as(target.token).get("/api/v1/admin/users")).status).toBe(200);

    const revoke = await as(boss.token).patch(`/api/v1/admin/team/${target.id}`, { permissions: [] });
    expect(revoke.status).toBe(200);
    expect((await as(target.token).get("/api/v1/admin/users")).status).toBe(403);
    expect((await as(target.token).get("/api/v1/admin/orders")).status).toBe(403);
  });

  itLive("`permissions: null` resets to the role defaults", async () => {
    const boss = await makeAdmin("super_admin");
    const target = await makeAdmin("moderator", []);
    const reset = await as(boss.token).patch(`/api/v1/admin/team/${target.id}`, { permissions: null });
    expect(reset.status).toBe(200);
    expect(reset.body.data.customPermissions).toBe(false);
    expect((await as(target.token).get("/api/v1/admin/users")).status).toBe(200);
  });

  itLive("team.manage and unknown permissions are rejected by validation", async () => {
    const boss = await makeAdmin("super_admin");
    const target = await makeAdmin("admin");
    for (const permissions of [[PERMISSION.teamManage], ["everything"]]) {
      const res = await as(boss.token).patch(`/api/v1/admin/team/${target.id}`, { permissions });
      expect(res.status).toBe(400);
    }
  });

  itLive("only super admins manage access; nobody can change their own", async () => {
    const boss = await makeAdmin("super_admin");
    const helper = await makeAdmin("admin", [PERMISSION.usersView]);

    // A regular admin can't reach the team API at all (and so can't give themselves anything).
    const self = await as(helper.token).patch(`/api/v1/admin/team/${helper.id}`, {
      permissions: Object.values(GRANTABLE_PERMISSIONS),
    });
    expect(self.status).toBe(403);

    // A super admin can't edit their own access either.
    const own = await as(boss.token).patch(`/api/v1/admin/team/${boss.id}`, { permissions: [] });
    expect(own.status).toBe(400);
  });

  itLive("invite with a custom page list stores it; super admin role ignores it", async () => {
    const boss = await makeAdmin("super_admin");
    const invited = await as(boss.token).post("/api/v1/admin/team/invite", {
      name: "Same Name",
      email: `invitee-${Date.now()}@perm-test.local`,
      role: "moderator",
      permissions: [PERMISSION.ticketsManage],
    });
    expect(invited.status).toBe(201);
    expect(invited.body.data.permissions).toEqual([PERMISSION.ticketsManage]);
    expect(invited.body.data.code).toMatch(/^ADM-/);

    const superInvite = await as(boss.token).post("/api/v1/admin/team/invite", {
      name: "Another Boss",
      email: `boss-${Date.now()}@perm-test.local`,
      role: "super_admin",
      permissions: [],
    });
    expect(superInvite.status).toBe(201);
    expect(superInvite.body.data.customPermissions).toBe(false);
    expect(superInvite.body.data.permissions).toContain(PERMISSION.teamManage);
  });

  itLive("admins with the same name are told apart by their unique code", async () => {
    const a = await makeAdmin("admin");
    const b = await makeAdmin("admin");
    expect(a.code).not.toBe(b.code);
    const boss = await makeAdmin("super_admin");
    const list = await as(boss.token).get("/api/v1/admin/team?q=Same%20Name");
    const codes = list.body.data.map((m: any) => m.code);
    expect(new Set(codes).size).toBe(codes.length);
    const byCode = await as(boss.token).get(`/api/v1/admin/team?q=${a.code}`);
    expect(byCode.body.data.map((m: any) => m.id)).toEqual([a.id]);
  });
});
