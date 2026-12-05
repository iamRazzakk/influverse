import type { AnyZodObject } from "zod";

/**
 * Metadata that request middlewares attach to themselves so the API docs generator
 * (src/apiDocs/openapi.ts) can read a route's validation schema and auth rules from the live router.
 * Attaching it changes nothing about how requests are handled.
 */
export const DOC_META = Symbol.for("influverse.docs.meta");

export type DocAuth =
  | { kind: "user"; roles: string[] }
  | { kind: "admin"; permissions: string[] }
  | { kind: "optionalUser" };

export type DocMeta = { schema?: AnyZodObject; auth?: DocAuth };

export const tagDoc = <T extends (...args: any[]) => any>(fn: T, meta: DocMeta): T => {
  (fn as any)[DOC_META] = meta;
  return fn;
};

export const readDoc = (fn: unknown): DocMeta | undefined =>
  typeof fn === "function" ? ((fn as any)[DOC_META] as DocMeta | undefined) : undefined;
