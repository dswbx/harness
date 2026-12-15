import { useStoredValue } from "@harness/api";
import { useDragDelta } from "@harness/ui";
import { type ReactNode, type PointerEvent as ReactPointerEvent, useRef, useState } from "react";
import type { Pt } from "../doc/geometry";
import { chatSizeStore, fitChatSize, type Size } from "./chatSize";

// The card beside a marker on the board (a pin's side chat, a comment's thread): where it goes, and
// the resizable side chat card.

/** Gap to the board's edges for a card beside a marker. */
export const EDGE = 12;
type Side = "right" | "left";

/** Which side of the pin at `tip` (screen px) a card `w` wide goes: right of it when it fits. */
const cardSide = (tip: Pt, w: number, room: Size): Side =>
   tip.x + 20 + w + EDGE <= room.w ? "right" : "left";

/**
 * Where the card of a pin (or comment) at `tip` (screen px) goes: right of the pin, else left of it (or on
 * `side`); inside the board.
 */
export function cardPlace(
   tip: Pt,
   w: number,
   h: number,
   room: Size,
   side = cardSide(tip, w, room),
) {
   const left = side === "right" ? tip.x + 20 : tip.x - w - 12;
   return {
      left: Math.max(EDGE, Math.min(left, room.w - w - EDGE)),
      top: Math.max(EDGE, Math.min(tip.y - 24, room.h - h - EDGE)),
   };
}

/** A card edge or corner that resizes it: `out` is the edge away from the pin. */
type Dir = "n" | "s" | "out" | "n-out" | "s-out";

/** Where a card is, relative to its pin's tip (screen px). */
type Offset = { dx: number; dy: number };

/**
 * The open side chat's card beside the pin at `tip` (screen px), resized from its top, bottom and
 * the edge away from the pin. The size is kept for all side chats (`chatSizeStore`). Once resized,
 * the card keeps its place next to the pin (so the edge under the pointer follows it) until it closes.
 * Key it by the pin.
 */
export function ChatCard({ tip, room, children }: { tip: Pt; room: Size; children: ReactNode }) {
   const stored = useStoredValue(chatSizeStore);
   const [live, setLive] = useState<Size | null>(null);
   const [held, setHeld] = useState<{ offset: Offset; side: Side } | null>(null);
   const start = useRef<{ size: Size; offset: Offset; side: Side; dir: Dir } | null>(null);
   const liveRef = useRef(live);
   const size = fitChatSize(live ?? stored, room, EDGE);
   const side = held?.side ?? cardSide(tip, size.w, room);
   const place = held
      ? {
           left: Math.max(EDGE, Math.min(tip.x + held.offset.dx, room.w - size.w - EDGE)),
           top: Math.max(EDGE, Math.min(tip.y + held.offset.dy, room.h - size.h - EDGE)),
        }
      : cardPlace(tip, size.w, size.h, room, side);
   const onDrag = useDragDelta({
      cursor: "default",
      onDelta: (dx, dy) => {
         const g = start.current;
         if (!g) return;
         const out = g.dir === "out" || g.dir.endsWith("-out");
         const top = g.dir.startsWith("n");
         const bottom = g.dir.startsWith("s");
         const grow = g.side === "right" ? dx : -dx;
         const next = fitChatSize(
            {
               w: out ? g.size.w + grow : g.size.w,
               h: top ? g.size.h - dy : bottom ? g.size.h + dy : g.size.h,
            },
            room,
            EDGE,
         );
         // The edge across from the dragged one stays where it was.
         setHeld({
            side: g.side,
            offset: {
               dx: g.side === "left" ? g.offset.dx + g.size.w - next.w : g.offset.dx,
               dy: top ? g.offset.dy + g.size.h - next.h : g.offset.dy,
            },
         });
         liveRef.current = next;
         setLive(next);
      },
      onEnd: () => {
         const l = liveRef.current;
         start.current = liveRef.current = null;
         setLive(null);
         if (l) void chatSizeStore.set(l);
      },
   });
   const cursorOf = (dir: Dir) => {
      if (dir === "n" || dir === "s") return "ns-resize";
      if (dir === "out") return "ew-resize";
      // The top corner on the right, or the bottom one on the left: a / diagonal.
      return (dir === "n-out") === (side === "right") ? "nesw-resize" : "nwse-resize";
   };
   const begin = (dir: Dir, e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const offset = { dx: place.left - tip.x, dy: place.top - tip.y };
      start.current = { size, offset, side, dir };
      setHeld({ offset, side });
      onDrag(e);
      // `useDragDelta` set its own cursor: the one for this edge wins until release.
      document.body.style.cursor = cursorOf(dir);
   };
   const outX = side === "right" ? "-right-1" : "-left-1";
   const handles: [Dir, string][] = [
      ["n", "inset-x-3 -top-1 h-2"],
      ["s", "inset-x-3 -bottom-1 h-2"],
      ["out", `inset-y-3 ${outX} w-2`],
      ["n-out", `${outX} -top-1 size-4`],
      ["s-out", `${outX} -bottom-1 size-4`],
   ];
   return (
      <div
         data-side-card
         className="pointer-events-auto absolute"
         style={{ ...place, width: size.w, height: size.h }}
      >
         {children}
         {handles.map(([dir, cls]) => (
            <div
               key={dir}
               aria-hidden
               className={`absolute z-20 touch-none ${cls}`}
               style={{ cursor: cursorOf(dir) }}
               onPointerDown={(e) => begin(dir, e)}
            />
         ))}
      </div>
   );
}
