import { type Stored, storedValue } from "@harness/api";

/** Where the Master Chat sits: bottom left (default), bottom center, or the right side, full height. */
export type Spot = "left" | "center" | "right";

/** The Master Chat's place, size (px) and state, per Session. At `right`, `h` is not used (full height). */
export type ChatLayout = { spot: Spot; w: number; h: number; minimized: boolean };

export const DEFAULT_LAYOUT: ChatLayout = { spot: "left", w: 420, h: 520, minimized: false };
export const MIN_W = 320;
export const MIN_H = 240;
/** The most the card takes of the board's width. */
const MAX_PART = 0.6;
/** The most the card takes of the board's height at the bottom (left, center). */
const MAX_H_PART = 0.8;
/** Gap to the board's edges. */
export const MARGIN = 12;
/**
 * Room kept free at the bottom right for the zoom bar and the Finder button next to it, so a card at
 * the bottom never covers them.
 */
export const BOTTOM_RIGHT_RESERVE = 300;

const SPOTS = new Set<string>(["left", "center", "right"]);
const size = (v: unknown, fallback: number) =>
   typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : fallback;

/**
 * The stored text to a layout. Missing, bad or partly bad data never throws: each field that is not
 * valid takes its default, so a value an older build wrote (or none) still loads.
 */
export function parseChatLayout(raw: string | null): ChatLayout {
   if (raw === null) return DEFAULT_LAYOUT;
   let v: unknown;
   try {
      v = JSON.parse(raw);
   } catch {
      return DEFAULT_LAYOUT;
   }
   if (typeof v !== "object" || v === null || Array.isArray(v)) return DEFAULT_LAYOUT;
   const o = v as Record<string, unknown>;
   return {
      spot:
         typeof o.spot === "string" && SPOTS.has(o.spot) ? (o.spot as Spot) : DEFAULT_LAYOUT.spot,
      w: size(o.w, DEFAULT_LAYOUT.w),
      h: size(o.h, DEFAULT_LAYOUT.h),
      minimized: typeof o.minimized === "boolean" ? o.minimized : DEFAULT_LAYOUT.minimized,
   };
}

const stores = new Map<string, Stored<ChatLayout>>();

/** The Session's Master Chat layout (per window: two windows may place it differently). */
export function chatLayoutStore(sessionId: string): Stored<ChatLayout> {
   let s = stores.get(sessionId);
   if (!s) {
      s = storedValue<ChatLayout>({
         key: `harness.canvas.chat.${sessionId}`,
         scope: { session: sessionId },
         parse: parseChatLayout,
         sync: false,
      });
      stores.set(sessionId, s);
   }
   return s;
}

export type Room = { w: number; h: number };
export type Frame = { left: number; top: number; width: number; height: number };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));

/** The largest card size at a spot in a board area of `room` (never under the minimum). */
export function maxSize(spot: Spot, room: Room): Room {
   const w = room.w * MAX_PART;
   const free =
      spot === "right"
         ? w
         : spot === "center"
           ? room.w - 2 * BOTTOM_RIGHT_RESERVE
           : room.w - MARGIN - BOTTOM_RIGHT_RESERVE;
   return {
      w: Math.max(MIN_W, Math.min(w, free)),
      h: spot === "right" ? room.h - 2 * MARGIN : Math.max(MIN_H, room.h * MAX_H_PART),
   };
}

/** The size a layout gets at its spot, kept between the minimum and `maxSize`. */
export function fitSize(l: Pick<ChatLayout, "spot" | "w" | "h">, room: Room): Room {
   const max = maxSize(l.spot, room);
   return {
      w: clamp(l.w, MIN_W, max.w),
      h: l.spot === "right" ? max.h : clamp(l.h, MIN_H, max.h),
   };
}

/** Where the card is drawn in a board area of `room`. */
export function frameOf(l: Pick<ChatLayout, "spot" | "w" | "h">, room: Room): Frame {
   const { w, h } = fitSize(l, room);
   if (l.spot === "right") return { left: room.w - MARGIN - w, top: MARGIN, width: w, height: h };
   // A narrow board: the centered card moves left, clear of the bottom right.
   const left =
      l.spot === "center"
         ? Math.max(
              MARGIN,
              Math.min(Math.round((room.w - w) / 2), room.w - BOTTOM_RIGHT_RESERVE - w),
           )
         : MARGIN;
   return { left, top: room.h - MARGIN - h, width: w, height: h };
}

/**
 * The largest part of a board of `room` the card at `frame` leaves free (null: no card): the strip
 * left, right or above it. Things the board shows to the user go there, not under the card.
 */
export function freeArea(
   room: Room,
   frame: Frame | null,
): { x: number; y: number; w: number; h: number } {
   const all = { x: 0, y: 0, w: room.w, h: room.h };
   if (!frame) return all;
   const right = frame.left + frame.width;
   const parts = [
      { x: 0, y: 0, w: frame.left, h: room.h },
      { x: right, y: 0, w: room.w - right, h: room.h },
      { x: 0, y: 0, w: room.w, h: frame.top },
   ];
   return parts.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
}

/** The spot a card dropped with the pointer at `x` snaps to: the board's left, middle or right third. */
export function snapSpot(x: number, roomW: number): Spot {
   if (x > (roomW * 2) / 3) return "right";
   if (x > roomW / 3) return "center";
   return "left";
}
