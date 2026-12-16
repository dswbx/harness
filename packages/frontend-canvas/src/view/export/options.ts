import { type Stored, storedValue } from "@harness/api";

// The options of an image export, kept for all boards (the last used ones). Stored data of any
// shape loads: each valid field over the defaults.

export type ImageFormat = "png" | "jpeg" | "svg";
/** `theme`: the board's background as drawn; `color`: `ExportOptions.color`. */
export type Ground = "theme" | "color" | "transparent";
export const SCALES = [1, 2, 3] as const;
export type Scale = (typeof SCALES)[number];

export type ExportOptions = {
   format: ImageFormat;
   ground: Ground;
   /** `#rrggbb`. */
   color: string;
   /** Space around the elements, canvas px. */
   padding: number;
   scale: Scale;
};

export const PADDING_MAX = 128;
export const PADDING_STEP = 4;
export const PADDING_PRESETS = [0, 16, 32, 64] as const;
/** The color swatches of the Color background. */
export const SWATCHES = ["#ffffff", "#f4f4f5", "#fdf6e3", "#18181b", "#000000"] as const;

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
   format: "png",
   ground: "theme",
   color: "#ffffff",
   padding: 32,
   scale: 2,
};

export const EXTENSION: Record<ImageFormat, string> = { png: "png", jpeg: "jpg", svg: "svg" };
export const MIME: Record<ImageFormat, string> = {
   png: "image/png",
   jpeg: "image/jpeg",
   svg: "image/svg+xml",
};

/** `#rgb` or `#rrggbb` (any case, spaces around) as `#rrggbb`; null for anything else. */
export function parseHex(v: unknown): string | null {
   if (typeof v !== "string") return null;
   const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
   if (!m) return null;
   const h = m[1]!.toLowerCase();
   return `#${h.length === 3 ? [...h].map((c) => c + c).join("") : h}`;
}

/** A padding held to 0..`PADDING_MAX` on the `PADDING_STEP` grid; null when not a number. */
export function clampPadding(v: unknown): number | null {
   if (typeof v !== "number" || !Number.isFinite(v)) return null;
   const n = Math.round(v / PADDING_STEP) * PADDING_STEP;
   return Math.min(PADDING_MAX, Math.max(0, n));
}

const oneOf =
   <T extends string | number>(...vs: readonly T[]) =>
   (v: unknown): v is T =>
      vs.includes(v as T);

/** The stored text to options; bad JSON, bad fields and unknown fields fall back to the defaults. */
export function parseExportOptions(raw: string | null): ExportOptions {
   const out: ExportOptions = { ...DEFAULT_EXPORT_OPTIONS };
   if (raw === null) return out;
   let v: unknown;
   try {
      v = JSON.parse(raw);
   } catch {
      return out;
   }
   if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
   const o = v as Record<string, unknown>;
   if (oneOf<ImageFormat>("png", "jpeg", "svg")(o.format)) out.format = o.format;
   if (oneOf<Ground>("theme", "color", "transparent")(o.ground)) out.ground = o.ground;
   out.color = parseHex(o.color) ?? out.color;
   out.padding = clampPadding(o.padding) ?? out.padding;
   if (oneOf(...SCALES)(o.scale)) out.scale = o.scale;
   return out;
}

/**
 * The options as they apply now: SVG only when `svg` (the elements can be vector), else PNG; JPEG
 * has no transparency (the theme background then).
 */
export function effectiveOptions(o: ExportOptions, svg: boolean): ExportOptions {
   const format = o.format === "svg" && !svg ? "png" : o.format;
   const ground = format === "jpeg" && o.ground === "transparent" ? "theme" : o.ground;
   return { ...o, format, ground };
}

export const exportOptionsStore: Stored<ExportOptions> = storedValue<ExportOptions>({
   key: "harness.canvas.export",
   scope: "app",
   parse: parseExportOptions,
});

/** A file name for the export, without extension: the given name made safe, else `canvas-export`. */
export function exportFileName(name: string | null | undefined): string {
   const safe = (name ?? "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: file systems refuse them
      .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .slice(0, 100)
      .replace(/^[\s.]+|[\s.]+$/g, "");
   return safe || "canvas-export";
}

/** `exportFileName(name)` plus the local date and time (`2026-12-16 21.05.09`): exports do not overwrite each other. */
export function stampedFileName(name: string | null | undefined, now = new Date()): string {
   const p = (n: number) => String(n).padStart(2, "0");
   const date = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
   const time = `${p(now.getHours())}.${p(now.getMinutes())}.${p(now.getSeconds())}`;
   return `${exportFileName(name)} ${date} ${time}`;
}

/** The name the user typed, with the format's extension (one they typed already is dropped). */
export function withExtension(name: string, format: ImageFormat): string {
   const base = exportFileName(name.replace(/\.(png|jpe?g|svg)$/i, ""));
   return `${base}.${EXTENSION[format]}`;
}
