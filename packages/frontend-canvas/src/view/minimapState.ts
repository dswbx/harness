import { codec, type Stored, storedValue } from "@harness/api";
import { boardOptionsStore, setBoardOptions } from "../board/boardOptions";
import { strokeColor, styleOf } from "../doc/look";
import type { CanvasElement } from "../doc/schema";

// The minimap: a small view of the whole board above the zoom bar. Pure parts here, for tests.

/** The minimap's size (px). As wide as the Finder (`w-72`), so the two line up above the zoom bar. */
export const MINIMAP = { w: 288, h: 160 } as const;

/** Elements without a color of their own (notes, terminals, files, images) in the minimap. */
const NEUTRAL = "color-mix(in oklab, var(--muted-foreground) 45%, transparent)";

/** An element's color in the minimap: its own color (shapes, texts), else a neutral grey. */
export function minimapColor(el: CanvasElement | undefined): string {
   if (!el) return "transparent";
   if (
      el.type === "rect" ||
      el.type === "ellipse" ||
      el.type === "text" ||
      el.type === "brace" ||
      el.type === "icon"
   )
      return `color-mix(in oklab, ${strokeColor(styleOf(el).color)} 70%, transparent)`;
   return NEUTRAL;
}

/** The stored text to the minimap's open state: missing or bad data reads as closed. */
export const parseMinimapOpen = codec.json((v): v is boolean => typeof v === "boolean", false);

const stores = new Map<string, Stored<boolean>>();

/** Whether the minimap is open in this Session (per window, like the Finder). */
export function minimapStore(sessionId: string): Stored<boolean> {
   let s = stores.get(sessionId);
   if (!s) {
      s = storedValue<boolean>({
         key: `harness.canvas.minimap.${sessionId}`,
         scope: { session: sessionId },
         parse: parseMinimapOpen,
         sync: false,
      });
      stores.set(sessionId, s);
   }
   return s;
}

/**
 * The minimap is a board option for all boards now. Until the options were written once, the open
 * state this Session had under its old key seeds it (the old key stays where it is).
 */
export function seedMinimapOption(sessionId: string): void {
   if (boardOptionsStore.has()) return;
   const old = minimapStore(sessionId);
   if (old.has()) setBoardOptions({ minimap: old.get() });
}
