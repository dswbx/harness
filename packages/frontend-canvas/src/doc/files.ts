import type { AddedFile, AttachmentInput } from "@harness/api";
import { newId } from "./make";
import type { CanvasElement } from "./schema";

// Files dropped on or pasted into the board (plan section 9): the core copies them into the Session
// (`AddAddedFiles`), and each becomes an `image` or a `file` element. Pure, so it is tested alone.

/** An image is shown at its natural size, at most this wide. */
export const IMAGE_MAX_W = 480;
/** An image whose size is unknown (its header could not be read). */
const IMAGE_FALLBACK = { w: 320, h: 240 };
/** A file element: icon, name and size. */
export const FILE_BOX = { w: 240, h: 64 };
/** Space between the elements of one drop, and how many go in a row. */
const GAP = 24;
const PER_ROW = 4;

/** Image types the core keeps as images (the rest are file elements), with their size limits. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MB = 1024 * 1024;
export const MAX_IMAGE_BYTES = 20 * MB;
export const MAX_FILE_BYTES = 100 * MB;

type Point = { x: number; y: number };
type Size = { w: number; h: number };

/** The box of an image: its natural size, scaled down to `IMAGE_MAX_W` wide, aspect kept. */
export function imageBox(naturalW: number, naturalH: number): Size {
   if (!(naturalW > 0 && naturalH > 0)) return IMAGE_FALLBACK;
   const w = Math.min(naturalW, IMAGE_MAX_W);
   return { w: Math.round(w), h: Math.max(1, Math.round((w * naturalH) / naturalW)) };
}

/**
 * Top-left corners for boxes placed around `at`: rows of up to 4 with 24 px between them, the whole
 * group centered on `at`, so several files never lie on top of each other.
 */
export function layoutAround(sizes: readonly Size[], at: Point): Point[] {
   const rows: Size[][] = [];
   for (let i = 0; i < sizes.length; i += PER_ROW) rows.push(sizes.slice(i, i + PER_ROW));
   const rowH = rows.map((r) => Math.max(...r.map((s) => s.h)));
   const totalH = rowH.reduce((a, h) => a + h, 0) + GAP * (rows.length - 1);
   const out: Point[] = [];
   let y = at.y - totalH / 2;
   rows.forEach((row, i) => {
      const rowW = row.reduce((a, s) => a + s.w, 0) + GAP * (row.length - 1);
      let x = at.x - rowW / 2;
      for (const s of row) {
         out.push({ x: Math.round(x), y: Math.round(y + (rowH[i]! - s.h) / 2) });
         x += s.w + GAP;
      }
      y += rowH[i]! + GAP;
   });
   return out;
}

/** The element for one file the core copied, with its top-left corner and size, made by `createdBy`. */
export function fileElement(
   f: AddedFile,
   box: { x: number; y: number; w: number; h: number },
   createdBy: string,
   createdAt = Date.now(),
): CanvasElement {
   const base = { ...box, style: {}, createdAt, createdBy };
   return isImage(f)
      ? {
           ...base,
           id: newId("image"),
           type: "image",
           path: f.path,
           naturalW: f.natural_w ?? 0,
           naturalH: f.natural_h ?? 0,
           crop: null,
        }
      : {
           ...base,
           id: newId("file"),
           type: "file",
           path: f.path,
           name: f.name,
           size: f.size,
           mime: f.mime,
        };
}

/** The elements for files the core copied, placed around `at` (canvas px), made now by the user. */
export function fileElements(files: readonly AddedFile[], at: Point): CanvasElement[] {
   const sizes = files.map(defaultSize);
   const spots = layoutAround(sizes, at);
   const createdAt = Date.now();
   return files.map((f, i) => fileElement(f, { ...spots[i]!, ...sizes[i]! }, "user", createdAt));
}

/** The size a dropped file gets: an image at its natural size (capped), any other file a card. */
export const defaultSize = (f: AddedFile): Size =>
   isImage(f) ? imageBox(f.natural_w ?? 0, f.natural_h ?? 0) : FILE_BOX;

/** Whether the core kept the file as an image (its type, whatever its header said). */
export const isImage = (f: AddedFile) => IMAGE_TYPES.has(f.mime);

/** Why a file is refused before its bytes are read (the core checks again), or null. */
export function tooLarge(file: { name: string; type: string; size: number }): string | null {
   const image = IMAGE_TYPES.has(file.type);
   const max = image ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
   if (file.size <= max) return null;
   return `${file.name} is too large: ${image ? "images" : "files"} can be at most ${max / MB} MB`;
}

/** Base64 of bytes, in chunks (a spread of millions of arguments would overflow the stack). */
function base64(bytes: Uint8Array): string {
   let bin = "";
   for (let i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
   return btoa(bin);
}

/**
 * Files from an HTML5 drop or a paste as inputs for `AddAddedFiles`. A pasted image without a name
 * (a screenshot) is called `pasted.<type>`. Throws when one is too large.
 */
export async function inputsOf(files: readonly File[]): Promise<AttachmentInput[]> {
   for (const f of files) {
      const why = tooLarge(f);
      if (why) throw new Error(why);
   }
   return Promise.all(
      files.map(async (f) => ({
         type: "data" as const,
         name:
            f.name ||
            (f.type.startsWith("image/") ? `pasted.${f.type.split("/")[1] ?? "png"}` : "pasted"),
         mime: f.type,
         data: base64(new Uint8Array(await f.arrayBuffer())),
      })),
   );
}

/** A byte count for people: `812 B`, `14 KB`, `3.2 MB`. */
export function formatBytes(n: number): string {
   if (n < 1024) return `${n} B`;
   const units = ["KB", "MB", "GB"];
   let v = n / 1024;
   let u = 0;
   while (v >= 1024 && u < units.length - 1) {
      v /= 1024;
      u++;
   }
   return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}
