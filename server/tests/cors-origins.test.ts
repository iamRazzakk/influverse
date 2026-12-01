/**
 * CORS whitelist built from WEBSITE_URL / DASHBOARD_URL / CORS_ORIGINS (production rules: no LAN fallback).
 * Each case loads a fresh copy of the config with its own env.
 */
const loadAllowed = (env: Record<string, string>) => {
  const saved = { ...process.env };
  Object.assign(process.env, { NODE_ENV: "production", CORS_ORIGINS: "" }, env);
  let isAllowedOrigin!: (origin: string) => boolean;
  jest.isolateModules(() => {
    ({ isAllowedOrigin } = require("../src/shared/corsOrigin"));
  });
  process.env = saved;
  return isAllowedOrigin;
};

describe("CORS origins (production)", () => {
  const live = {
    WEBSITE_URL: "https://influverse.ch",
    DASHBOARD_URL: "https://admin.influverse.ch",
    API_URL: "https://api.influverse.ch",
  };

  it("allows the website, its www variant and the dashboard", () => {
    const allowed = loadAllowed(live);
    expect(allowed("https://influverse.ch")).toBe(true);
    expect(allowed("https://www.influverse.ch")).toBe(true);
    expect(allowed("https://admin.influverse.ch")).toBe(true);
  });

  it("rejects other sites, plain http and the old IP in production", () => {
    const allowed = loadAllowed(live);
    expect(allowed("https://evil.example")).toBe(false);
    expect(allowed("http://influverse.ch")).toBe(false);
    expect(allowed("http://2.24.156.101:3000")).toBe(false);
  });

  it("CORS_ORIGINS adds origins without dropping the website / dashboard", () => {
    const allowed = loadAllowed({ ...live, CORS_ORIGINS: "https://staging.influverse.ch/" });
    expect(allowed("https://staging.influverse.ch")).toBe(true);
    expect(allowed("https://influverse.ch")).toBe(true);
    expect(allowed("https://admin.influverse.ch")).toBe(true);
  });

  it("trailing slashes in env values don't break matching", () => {
    const allowed = loadAllowed({ ...live, WEBSITE_URL: "https://influverse.ch/", DASHBOARD_URL: "https://admin.influverse.ch/" });
    expect(allowed("https://influverse.ch")).toBe(true);
    expect(allowed("https://admin.influverse.ch")).toBe(true);
  });
});
