import { codec, type Stored, storedValue } from "@harness/api";

export type Size = { w: number; h: number };

/** A side chat card's size when the user has not resized one. */
export const CHAT_SIZE: Size = { w: 380, h: 500 };
/** The smallest side chat card. */
export const CHAT_MIN: Size = { w: 300, h: 240 };

const isSize = (v: unknown): v is Size =>
   !!v &&
   typeof v === "object" &&
   Number.isFinite((v as Size).w) &&
   Number.isFinite((v as Size).h) &&
   (v as Size).w > 0 &&
   (v as Size).h > 0;

/** The size of side chat cards, as the user last resized one (for all canvases; bad data reads as the default). */
export const chatSizeStore: Stored<Size> = storedValue<Size>({
   key: "harness.canvas.sideChatSize",
   scope: "app",
   parse: codec.json(isSize, CHAT_SIZE),
});

/** `size` within the least size and the board area `room` (less `edge` on each side). */
export function fitChatSize(size: Size, room: Size, edge: number): Size {
   const fit = (v: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(v, hi)));
   return {
      w: fit(size.w, CHAT_MIN.w, room.w - 2 * edge),
      h: fit(size.h, CHAT_MIN.h, room.h - 2 * edge),
   };
}
