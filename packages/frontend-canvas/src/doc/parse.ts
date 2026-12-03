import {
   type CanvasDoc,
   docSchema,
   ELEMENT_SCHEMAS,
   type ElementType,
   unknownElementSchema,
} from "./schema";

/** The version this build writes. */
export const CURRENT_VERSION = 1;

/**
 * Migrations by version: `MIGRATIONS[n]` turns a version `n` document into version `n + 1`. Old
 * documents must keep loading (the app is published): add one per new version, with a fixture test
 * of the old format. None yet: v1 is the first version.
 */
const MIGRATIONS: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>> = {};

export type ParseResult = { ok: true; doc: CanvasDoc } | { ok: false; error: string };

export const emptyDoc = (): CanvasDoc => ({ version: 1, elements: [] });

/** The file's text: indented, so the Agent and people can read and edit it. */
export const serialize = (doc: CanvasDoc): string => `${JSON.stringify(doc, null, 2)}\n`;

const where = (location: string) => location || "/";

/** Reads a Canvas Document from the file's text: checks it and migrates it to `CURRENT_VERSION`. */
export function parse(text: string): ParseResult {
   let value: unknown;
   try {
      value = JSON.parse(text);
   } catch {
      return { ok: false, error: "the file is not valid JSON" };
   }
   return parseValue(value);
}

/** As `parse`, for a value already read from JSON. */
export function parseValue(value: unknown): ParseResult {
   if (typeof value !== "object" || value === null || Array.isArray(value))
      return { ok: false, error: "the file is not a JSON object" };
   let doc = value as Record<string, unknown>;
   const version = doc.version;
   if (typeof version !== "number" || !Number.isInteger(version) || version < 1)
      return { ok: false, error: "the file has no valid version" };
   if (version > CURRENT_VERSION)
      return { ok: false, error: `the file is version ${version}, written by a newer app version` };
   for (let v = version; v < CURRENT_VERSION; v++) {
      const migrate = MIGRATIONS[v];
      if (!migrate) return { ok: false, error: `no migration from version ${v}` };
      doc = migrate(doc);
   }
   const top = docSchema.validate(doc);
   if (!top.valid) {
      const e = top.errors[0];
      return { ok: false, error: `${where(e?.instanceLocation ?? "")}: ${e?.error ?? "invalid"}` };
   }
   const elements = doc.elements as Record<string, unknown>[];
   const ids = new Set<string>();
   for (const [i, el] of elements.entries()) {
      const error = elementError(el);
      if (error) return { ok: false, error: `/elements/${i}: ${error}` };
      const id = el.id as string;
      if (ids.has(id)) return { ok: false, error: `/elements/${i}: duplicate id ${id}` };
      ids.add(id);
   }
   return { ok: true, doc: doc as CanvasDoc };
}

/**
 * Why `el` is not a valid element; null when it is. An element of an unknown type (a newer build
 * wrote it) is valid when it has the box fields: it is kept as it is.
 */
export function elementError(el: unknown): string | null {
   const type = (el as { type?: unknown } | null)?.type;
   if (typeof type !== "string" || type === "")
      return `unknown element type ${JSON.stringify(type)}`;
   if (!Object.hasOwn(ELEMENT_SCHEMAS, type)) {
      const u = unknownElementSchema.validate(el);
      if (u.valid) return null;
      const e = u.errors[0];
      return `unknown element type ${JSON.stringify(type)} ${where(e?.instanceLocation ?? "")}: ${e?.error ?? "invalid"}`;
   }
   const r = ELEMENT_SCHEMAS[type as ElementType].validate(el);
   if (r.valid) return null;
   const e = r.errors[0];
   return `${type} ${where(e?.instanceLocation ?? "")}: ${e?.error ?? "invalid"}`;
}
