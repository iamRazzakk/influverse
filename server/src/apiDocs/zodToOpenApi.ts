import type { ZodTypeAny } from "zod";

/**
 * Zod (v3) → OpenAPI 3.0 schema, for the API docs. Covers the Zod types this codebase uses;
 * anything unknown becomes `{}` (any value) instead of failing. Transforms / refinements are
 * documented by their input side, which is what a client sends.
 */
export type OpenApiSchema = Record<string, any>;

const MAX_DEPTH = 12;

const def = (schema: ZodTypeAny): any => (schema as any)._def;

/** Optional / default wrappers make a field not required. */
export const isOptional = (schema: ZodTypeAny): boolean => {
  const d = def(schema);
  switch (d?.typeName) {
    case "ZodOptional":
    case "ZodDefault":
      return true;
    case "ZodNullable":
    case "ZodEffects":
    case "ZodBranded":
    case "ZodReadonly":
    case "ZodCatch":
      return isOptional(d.innerType ?? d.schema ?? d.type);
    case "ZodPipeline":
      return isOptional(d.in);
    default:
      return false;
  }
};

const stringSchema = (d: any): OpenApiSchema => {
  const out: OpenApiSchema = { type: "string" };
  for (const check of d.checks ?? []) {
    switch (check.kind) {
      case "min":
        out.minLength = check.value;
        break;
      case "max":
        out.maxLength = check.value;
        break;
      case "length":
        out.minLength = out.maxLength = check.value;
        break;
      case "email":
        out.format = "email";
        break;
      case "url":
        out.format = "uri";
        break;
      case "uuid":
        out.format = "uuid";
        break;
      case "datetime":
        out.format = "date-time";
        break;
      case "date":
        out.format = "date";
        break;
      case "regex":
        out.pattern = check.regex.source;
        break;
    }
  }
  return out;
};

const numberSchema = (d: any): OpenApiSchema => {
  const out: OpenApiSchema = { type: "number" };
  for (const check of d.checks ?? []) {
    // OpenAPI 3.0: exclusive bounds are a boolean next to minimum / maximum.
    if (check.kind === "int") out.type = "integer";
    if (check.kind === "min") {
      out.minimum = check.value;
      if (!check.inclusive) out.exclusiveMinimum = true;
    }
    if (check.kind === "max") {
      out.maximum = check.value;
      if (!check.inclusive) out.exclusiveMaximum = true;
    }
  }
  return out;
};

export const zodToOpenApi = (schema: ZodTypeAny | undefined, depth = 0): OpenApiSchema => {
  if (!schema || depth > MAX_DEPTH) return {};
  const d = def(schema);
  const next = (s: ZodTypeAny) => zodToOpenApi(s, depth + 1);
  const withDescription = (out: OpenApiSchema) => (d?.description ? { ...out, description: d.description } : out);

  switch (d?.typeName) {
    case "ZodString":
      return withDescription(stringSchema(d));
    case "ZodNumber":
      return withDescription(numberSchema(d));
    case "ZodBigInt":
      return withDescription({ type: "integer", format: "int64" });
    case "ZodBoolean":
      return withDescription({ type: "boolean" });
    case "ZodDate":
      return withDescription({ type: "string", format: "date-time" });
    case "ZodLiteral":
      return withDescription({ type: typeof d.value === "number" ? "number" : typeof d.value === "boolean" ? "boolean" : "string", enum: [d.value] });
    case "ZodEnum":
      return withDescription({ type: "string", enum: [...d.values] });
    case "ZodNativeEnum": {
      const values = Object.values(d.values).filter((v) => typeof d.values[v as any] !== "number");
      return withDescription({ enum: values });
    }
    case "ZodArray": {
      const out: OpenApiSchema = { type: "array", items: next(d.type) };
      if (d.minLength) out.minItems = d.minLength.value;
      if (d.maxLength) out.maxItems = d.maxLength.value;
      if (d.exactLength) out.minItems = out.maxItems = d.exactLength.value;
      return withDescription(out);
    }
    case "ZodSet":
      return withDescription({ type: "array", uniqueItems: true, items: next(d.valueType) });
    case "ZodTuple":
      return withDescription({ type: "array", items: { oneOf: d.items.map(next) }, minItems: d.items.length });
    case "ZodObject": {
      const shape = typeof d.shape === "function" ? d.shape() : d.shape;
      const properties: Record<string, OpenApiSchema> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape ?? {})) {
        properties[key] = next(value as ZodTypeAny);
        if (!isOptional(value as ZodTypeAny)) required.push(key);
      }
      const out: OpenApiSchema = { type: "object", properties };
      if (required.length) out.required = required;
      return withDescription(out);
    }
    case "ZodRecord":
      return withDescription({ type: "object", additionalProperties: next(d.valueType) });
    case "ZodMap":
      return withDescription({ type: "object", additionalProperties: next(d.valueType) });
    case "ZodUnion":
    case "ZodDiscriminatedUnion": {
      const options = Array.isArray(d.options) ? d.options : [...d.options.values()];
      return withDescription({ oneOf: options.map(next) });
    }
    case "ZodIntersection":
      return withDescription({ allOf: [next(d.left), next(d.right)] });
    case "ZodOptional":
      return next(d.innerType);
    case "ZodNullable":
      return { ...next(d.innerType), nullable: true };
    case "ZodDefault": {
      const out = next(d.innerType);
      try {
        const value = d.defaultValue();
        if (value !== undefined && typeof value !== "function") out.default = value;
      } catch {
        /* default factory needs runtime state; skip it */
      }
      return withDescription(out);
    }
    case "ZodCatch":
    case "ZodReadonly":
      return next(d.innerType);
    case "ZodBranded":
      return next(d.type);
    case "ZodEffects":
      return withDescription(next(d.schema));
    case "ZodPipeline":
      return next(d.in);
    case "ZodLazy":
      return next(d.getter());
    case "ZodNull":
      return { nullable: true };
    default:
      // ZodAny, ZodUnknown, anything new.
      return withDescription({});
  }
};

/** The properties of an object schema (unwrapping effects / optional), or null when it is not an object. */
export const objectShape = (schema: ZodTypeAny | undefined): Record<string, ZodTypeAny> | null => {
  let current: any = schema;
  for (let i = 0; current && i < MAX_DEPTH; i++) {
    const d = def(current);
    if (d?.typeName === "ZodObject") return typeof d.shape === "function" ? d.shape() : d.shape;
    current = d?.innerType ?? d?.schema ?? d?.in ?? (d?.typeName === "ZodBranded" ? d.type : undefined);
  }
  return null;
};
