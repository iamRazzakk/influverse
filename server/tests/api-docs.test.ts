import request from "supertest";
import app from "../src/app";
import config from "../src/config";
import { DOCS_PATH } from "../src/apiDocs/docs.routes";

/** Private Swagger docs: generated spec, Basic Auth, production lock. */
describe("API docs", () => {
  const saved = { docs: { ...config.docs }, isProd: config.isProd };
  afterEach(() => {
    Object.assign(config.docs, saved.docs);
    (config as any).isProd = saved.isProd;
  });

  const getSpec = async () => {
    const res = await request(app).get(`${DOCS_PATH}/openapi.json`);
    expect(res.status).toBe(200);
    return res.body;
  };
  const operations = (spec: any) =>
    Object.entries(spec.paths).flatMap(([path, methods]: [string, any]) =>
      Object.entries(methods).map(([method, op]: [string, any]) => ({ method, path, op })),
    );

  it("serves Swagger UI with pinned SRI assets and a strict CSP", async () => {
    const res = await request(app).get(DOCS_PATH);
    expect(res.status).toBe(200);
    expect(res.text).toContain("swagger-ui-dist@5.36.0/swagger-ui-bundle.js");
    expect(res.text).toMatch(/integrity="sha384-[A-Za-z0-9+/=]+"/);
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    const init = await request(app).get(`${DOCS_PATH}/init.js`);
    expect(init.status).toBe(200);
    expect(init.text).toContain(`${DOCS_PATH}/openapi.json`);
  });

  it("generates the spec from the live routes, with auth and Zod schemas", async () => {
    const spec = await getSpec();
    const ops = operations(spec);
    expect(spec.openapi).toBe("3.0.3");
    expect(ops.length).toBeGreaterThan(100);

    // Express params become OpenAPI params.
    expect(Object.keys(spec.paths).some((p) => p.includes(":"))).toBe(false);

    // Router-level userAuth("brand", "creator") reaches every offer route; the route's own narrower rule wins.
    const decline = spec.paths["/offers/{id}/decline"].post;
    expect(decline.security).toEqual([{ userBearer: [] }, { userCookie: [] }]);
    expect(decline.description).toContain("`brand` or `creator`");
    expect(decline.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: "id", in: "path", required: true })]));
    expect(spec.paths["/offers"].post.description).toContain("`brand`");
    expect(spec.paths["/offers"].post.description).not.toContain("creator");

    // Body schema from validateRequest.
    const login = spec.paths["/auth/login"].post;
    expect(login.security).toEqual([]);
    const body = login.requestBody.content["application/json"].schema;
    expect(body.properties.email).toMatchObject({ type: "string", format: "email" });
    expect(body.required).toEqual(expect.arrayContaining(["email", "password"]));

    // Every admin route needs an admin token, except logging in / session / invite acceptance.
    const openAdmin = ops.filter((o) => o.path.startsWith("/admin/") && !o.op.security.length).map((o) => o.path);
    for (const path of openAdmin) expect(path).toMatch(/^\/admin\/auth\//);
    expect(ops.filter((o) => o.path.startsWith("/admin/") && o.op.security.length).length).toBeGreaterThan(20);
  });

  it("asks for Basic Auth when credentials are configured", async () => {
    Object.assign(config.docs, { username: "docs", password: "correct horse battery" });
    const none = await request(app).get(DOCS_PATH);
    expect(none.status).toBe(401);
    expect(none.headers["www-authenticate"]).toMatch(/^Basic /);
    expect((await request(app).get(`${DOCS_PATH}/openapi.json`).auth("docs", "wrong")).status).toBe(401);
    expect((await request(app).get(`${DOCS_PATH}/openapi.json`).auth("docs", "correct horse battery")).status).toBe(200);
  });

  it("stays off in production until credentials are set", async () => {
    Object.assign(config.docs, { username: undefined, password: undefined });
    (config as any).isProd = true;
    const res = await request(app).get(`${DOCS_PATH}/openapi.json`);
    expect(res.status).toBe(503);
    expect(res.text).toContain("DOCS_USERNAME");
  });
});
