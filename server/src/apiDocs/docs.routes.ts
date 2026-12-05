import crypto from "crypto";
import fs from "fs";
import path from "path";
import express, { NextFunction, Request, Response } from "express";
import config from "../config";
import apiRouter from "../app/routes";
import { buildOpenApiSpec } from "./openapi";

/**
 * Private API docs (Swagger UI), mounted at DOCS_PATH:
 *   GET /private/influverse/docs               → Swagger UI
 *   GET /private/influverse/docs/openapi.json  → the spec (generated from the live router)
 *
 * Protected by HTTP Basic Auth (DOCS_USERNAME / DOCS_PASSWORD). In production the docs stay off
 * until both are set. Swagger UI comes from jsDelivr pinned to one version with SRI hashes
 * (checked against the npm tarball), so a changed file on the CDN is refused by the browser.
 */
export const DOCS_PATH = "/private/influverse/docs";

const SWAGGER_UI = {
  version: "5.36.0",
  js: "sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+",
  css: "sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc",
};
const CDN = `https://cdn.jsdelivr.net/npm/swagger-ui-dist@${SWAGGER_UI.version}`;

const CSP = [
  "default-src 'none'",
  `script-src 'self' ${CDN}/`,
  // Swagger UI sets inline styles on its elements.
  `style-src ${CDN}/ 'unsafe-inline'`,
  "img-src 'self' data: https:",
  "font-src data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest();
const safeEqual = (a: string, b: string) => crypto.timingSafeEqual(sha256(a), sha256(b));

const requireDocsLogin = (req: Request, res: Response, next: NextFunction) => {
  const { username, password } = config.docs;
  if (!username || !password) {
    if (!config.isProd) return next();
    res.status(503).type("text/plain").send("API docs are off. Set DOCS_USERNAME and DOCS_PASSWORD in the server .env, then restart.");
    return;
  }
  const header = req.headers.authorization ?? "";
  if (header.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const split = decoded.indexOf(":");
    const user = split >= 0 ? decoded.slice(0, split) : "";
    const pass = split >= 0 ? decoded.slice(split + 1) : "";
    // Both compared every time (no early exit), so timing doesn't reveal which one was wrong.
    const userOk = safeEqual(user, username);
    const passOk = safeEqual(pass, password);
    if (userOk && passOk) return next();
  }
  res.setHeader("WWW-Authenticate", 'Basic realm="INFLUVERSE API docs", charset="UTF-8"');
  res.status(401).type("text/plain").send("Login required");
};

const packageVersion = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")).version ?? "1.0.0";
  } catch {
    return "1.0.0";
  }
})();

// Built on first request: by then every router has registered its routes.
let cachedSpec: string | null = null;
const spec = () =>
  (cachedSpec ??= JSON.stringify(buildOpenApiSpec(apiRouter, { version: packageVersion, apiBase: "/api/v1" })));

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>INFLUVERSE API docs</title>
  <link rel="stylesheet" href="${CDN}/swagger-ui.css" integrity="${SWAGGER_UI.css}" crossorigin="anonymous" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${CDN}/swagger-ui-bundle.js" integrity="${SWAGGER_UI.js}" crossorigin="anonymous"></script>
  <script src="${DOCS_PATH}/init.js"></script>
</body>
</html>`;

const initJs = `window.ui = SwaggerUIBundle({
  url: ${JSON.stringify(`${DOCS_PATH}/openapi.json`)},
  dom_id: "#swagger-ui",
  deepLinking: true,
  persistAuthorization: true,
  displayRequestDuration: true,
  docExpansion: "none",
  filter: true,
  tryItOutEnabled: false,
  // The API's CSRF check accepts cookie-authenticated writes that carry this header.
  requestInterceptor: function (req) {
    req.headers["X-Requested-With"] = "XMLHttpRequest";
    return req;
  },
});
`;

const noStore = (res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
};

const docsRouter = express.Router();
docsRouter.use(requireDocsLogin);

docsRouter.get("/", (_req: Request, res: Response) => {
  noStore(res);
  res.setHeader("Content-Security-Policy", CSP);
  res.type("html").send(html);
});

docsRouter.get("/init.js", (_req: Request, res: Response) => {
  noStore(res);
  res.type("application/javascript").send(initJs);
});

docsRouter.get("/openapi.json", (_req: Request, res: Response) => {
  noStore(res);
  res.type("application/json").send(spec());
});

export default docsRouter;
