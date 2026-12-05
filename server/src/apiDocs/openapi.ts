import type { Router } from "express";
import type { AnyZodObject, ZodTypeAny } from "zod";
import { DocAuth, readDoc } from "./meta";
import { isOptional, objectShape, OpenApiSchema, zodToOpenApi } from "./zodToOpenApi";

/**
 * Builds the OpenAPI 3.0 spec from the live Express router, so the docs can't drift from the code:
 * every route's method + path, its auth (userAuth roles / adminAuth permissions, including the ones
 * a router applies to all its routes with `.use`) and its validateRequest Zod schema
 * (body, query, path params). Nothing is hand-listed here.
 */

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

type Collected = {
  method: (typeof METHODS)[number];
  path: string; // express style, relative to /api/v1: /offers/:id
  tag: string;
  schemas: AnyZodObject[];
  auth?: DocAuth;
};

/** Express 4 stores a mount path only as a RegExp: `^\/offers\/?(?=\/|$)` → `/offers`, params → `:name`. */
const mountPath = (layer: any): string => {
  if (layer.regexp?.fast_slash) return "";
  let i = 0;
  const source: string = layer.regexp?.source ?? "";
  return source
    .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, () => `:${layer.keys?.[i++]?.name ?? "param"}`)
    .replace(/^\^/, "")
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, "")
    .replace(/\\(.)/g, "$1");
};

const isRouter = (handle: any) => typeof handle === "function" && Array.isArray(handle.stack);

/** Router-level auth then route-level auth: the route's own rule is the narrower one, so it wins. */
const mergeAuth = (outer?: DocAuth, inner?: DocAuth): DocAuth | undefined => {
  if (!inner) return outer;
  if (!outer) return inner;
  if (outer.kind === "admin" && inner.kind === "admin") {
    return { kind: "admin", permissions: [...new Set([...outer.permissions, ...inner.permissions])] };
  }
  if (outer.kind === "user" && inner.kind === "user") return inner.roles.length ? inner : outer;
  return inner;
};

const walk = (router: any, prefix: string, inherited: DocAuth | undefined, tag: string | undefined, out: Collected[]) => {
  let auth = inherited;
  for (const layer of router.stack ?? []) {
    if (layer.route) {
      const route = layer.route;
      const paths: string[] = Array.isArray(route.path) ? route.path : [route.path];
      let routeAuth: DocAuth | undefined;
      const schemas: AnyZodObject[] = [];
      for (const handler of route.stack ?? []) {
        const meta = readDoc(handler.handle);
        if (meta?.auth) routeAuth = mergeAuth(routeAuth, meta.auth);
        if (meta?.schema) schemas.push(meta.schema);
      }
      for (const method of METHODS) {
        if (!route.methods?.[method]) continue;
        for (const p of paths) {
          if (typeof p !== "string") continue;
          out.push({ method, path: `${prefix}${p === "/" ? "" : p}` || "/", tag: tag ?? "public", schemas, auth: mergeAuth(auth, routeAuth) });
        }
      }
    } else if (isRouter(layer.handle)) {
      const mount = mountPath(layer);
      // Tag = the first mount (offers, me, …); under /admin also the second one (admin/orders).
      const childTag = !tag ? mount.replace(/^\//, "") || undefined : tag === "admin" ? `admin${mount}` : tag;
      walk(layer.handle, `${prefix}${mount}`, auth, childTag, out);
    } else {
      // `router.use(middleware)` applies to every route declared after it in this router.
      const meta = readDoc(layer.handle);
      if (meta?.auth && mountPath(layer) === "") auth = mergeAuth(auth, meta.auth);
    }
  }
};

const toOpenApiPath = (path: string) => path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");

/** Merges the `body` / `query` / `params` parts of every validateRequest schema on the route. */
const partsOf = (schemas: AnyZodObject[]) => {
  const parts: Record<"body" | "query" | "params", ZodTypeAny[]> = { body: [], query: [], params: [] };
  for (const schema of schemas) {
    const shape = objectShape(schema) ?? {};
    for (const key of ["body", "query", "params"] as const) if (shape[key]) parts[key].push(shape[key]);
  }
  return parts;
};

const parameters = (location: "query" | "path", schemas: ZodTypeAny[], pathParams: string[]) => {
  const params = new Map<string, OpenApiSchema>();
  for (const schema of schemas) {
    for (const [name, field] of Object.entries(objectShape(schema) ?? {})) {
      const fieldSchema = zodToOpenApi(field);
      const { description, ...rest } = fieldSchema;
      params.set(name, {
        name,
        in: location,
        required: location === "path" || !isOptional(field),
        schema: rest,
        ...(description ? { description } : {}),
      });
    }
  }
  if (location === "path") {
    for (const name of pathParams) {
      if (!params.has(name)) params.set(name, { name, in: "path", required: true, schema: { type: "string" } });
    }
  }
  return [...params.values()];
};

const describeAuth = (auth?: DocAuth): string => {
  if (!auth) return "Public — no login needed.";
  if (auth.kind === "optionalUser") return "Public. If a user is logged in, the response is personalised.";
  if (auth.kind === "user") return `**Website user** login required${auth.roles.length ? ` — role: \`${auth.roles.join("` or `")}\`` : " (any role)"}.`;
  return `**Dashboard admin** login required${auth.permissions.length ? ` — permission: \`${auth.permissions.join("`, `")}\`` : ""}.`;
};

const securityFor = (auth?: DocAuth) => {
  if (!auth) return [];
  if (auth.kind === "optionalUser") return [{}, { userBearer: [] }, { userCookie: [] }];
  if (auth.kind === "user") return [{ userBearer: [] }, { userCookie: [] }];
  return [{ adminBearer: [] }];
};

const summaryOf = (method: string, path: string) => {
  const words = path
    .split("/")
    .filter((s) => s && !s.startsWith(":"))
    .slice(-2)
    .join(" ")
    .replace(/[-_]/g, " ");
  return `${method.toUpperCase()} ${words || "root"}`;
};

const envelope = (description: string): OpenApiSchema => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/ApiResponse" } } },
});

const errorResponse = (description: string): OpenApiSchema => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
});

export const buildOpenApiSpec = (apiRouter: Router, opts: { version: string; apiBase: string }) => {
  const collected: Collected[] = [];
  walk(apiRouter, "", undefined, undefined, collected);

  const paths: Record<string, Record<string, OpenApiSchema>> = {};
  const tags = new Set<string>();
  const seenOperationIds = new Set<string>();

  for (const item of collected) {
    const apiPath = toOpenApiPath(item.path);
    const pathParams = [...item.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]);
    const parts = partsOf(item.schemas);
    tags.add(item.tag);

    let operationId = `${item.method}${item.path.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ""))}`;
    while (seenOperationIds.has(operationId)) operationId += "_";
    seenOperationIds.add(operationId);

    const operation: OpenApiSchema = {
      tags: [item.tag],
      summary: summaryOf(item.method, item.path),
      description: describeAuth(item.auth),
      operationId,
      parameters: [...parameters("path", parts.params, pathParams), ...parameters("query", parts.query, [])],
      responses: {
        "200": envelope("Success — `{ success, message, data, meta? }`"),
        ...(item.schemas.length ? { "400": errorResponse("Validation failed") } : {}),
        ...(item.auth && item.auth.kind !== "optionalUser"
          ? { "401": errorResponse("Not logged in / token expired"), "403": errorResponse("Logged in, but not allowed") }
          : {}),
        "429": errorResponse("Too many requests"),
      },
      security: securityFor(item.auth),
    };

    if (parts.body.length && item.method !== "get") {
      const body = parts.body.length === 1 ? zodToOpenApi(parts.body[0]) : { allOf: parts.body.map((b) => zodToOpenApi(b)) };
      operation.requestBody = {
        required: !parts.body.every((b) => isOptional(b)),
        content: { "application/json": { schema: body } },
      };
    }

    (paths[apiPath] ??= {})[item.method] = operation;
  }

  const sortedTags = [...tags].sort((a, b) => Number(a.startsWith("admin")) - Number(b.startsWith("admin")) || a.localeCompare(b));

  return {
    openapi: "3.0.3",
    info: {
      title: "INFLUVERSE API",
      version: opts.version,
      description: [
        "Generated from the running server's routes and Zod validation, so it always matches the deployed code.",
        "",
        "**Log in to try endpoints**",
        "- Website user: `POST /auth/login`, then *Authorize* → `userBearer` with the access token (or rely on the `at` cookie when this page is on the API domain).",
        "- Dashboard admin: `POST /admin/auth/login`, then *Authorize* → `adminBearer`.",
        "",
        "Responses: `{ success, message, data, meta? }`. Errors: `{ success: false, message, errorMessages[] }`.",
        "Real-time chat events (socket.io) are not REST and are not listed here.",
      ].join("\n"),
    },
    servers: [{ url: opts.apiBase, description: "This server" }],
    tags: sortedTags.map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        userBearer: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "Website (brand / creator) access token" },
        userCookie: { type: "apiKey", in: "cookie", name: "at", description: "Website access cookie (set by /auth/login)" },
        adminBearer: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "Dashboard admin access token" },
      },
      schemas: {
        ApiResponse: {
          type: "object",
          properties: {
            success: { type: "boolean", example: true },
            message: { type: "string" },
            data: {},
            meta: {
              type: "object",
              properties: {
                page: { type: "integer" },
                limit: { type: "integer" },
                total: { type: "integer" },
                totalPages: { type: "integer" },
                nextCursor: { type: "string", nullable: true },
              },
            },
          },
        },
        ApiError: {
          type: "object",
          properties: {
            success: { type: "boolean", example: false },
            message: { type: "string" },
            errorMessages: {
              type: "array",
              items: { type: "object", properties: { path: { type: "string" }, message: { type: "string" } } },
            },
          },
        },
      },
    },
  };
};
