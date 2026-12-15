import { codec, type Stored, storedValue } from "@harness/api";

/**
 * The open subcanvas's view, for layers drawn over its window (side chat pins): which subcanvas, and
 * its React Flow transform (screen offset in the window and zoom).
 */
export type SubView = { frame: string; transform: readonly [number, number, number] };

/** One value the View watches (`useSyncExternalStore`). */
export class Watched<T> {
   private readonly listeners = new Set<() => void>();
   constructor(private value: T) {}
   get = (): T => this.value;
   set(value: T) {
      if (value === this.value) return;
      this.value = value;
      for (const l of [...this.listeners]) l();
   }
   subscribe = (l: () => void) => {
      this.listeners.add(l);
      return () => {
         this.listeners.delete(l);
      };
   };
}

/** The board's camera: React Flow's viewport (screen offset and zoom). */
export type Camera = { x: number; y: number; zoom: number };

const isCamera = (v: unknown): v is Camera => {
   const c = v as Partial<Camera> | null;
   return (
      typeof c === "object" &&
      c !== null &&
      Number.isFinite(c.x) &&
      Number.isFinite(c.y) &&
      typeof c.zoom === "number" &&
      c.zoom > 0
   );
};

const stores = new Map<string, Stored<Camera | null>>();

/** The storage key of a camera: the board's, or subcanvas `frameId`'s (`#frameId`). */
export const cameraKey = (sessionId: string, frameId?: string | null) =>
   `harness.canvas.view.${sessionId}${frameId ? `#${frameId}` : ""}`;

/**
 * Where the user last looked at the Session's board (null: never), per Session and per webview.
 * With `frameId`: in that subcanvas, relative to its origin (`toFrameCamera`).
 */
export function cameraStore(sessionId: string, frameId?: string | null): Stored<Camera | null> {
   const key = cameraKey(sessionId, frameId);
   let s = stores.get(key);
   if (!s) {
      s = storedValue<Camera | null>({
         key,
         scope: { session: sessionId },
         parse: codec.json(isCamera, null),
         sync: false,
      });
      stores.set(key, s);
   }
   return s;
}

type Point = { x: number; y: number };

/**
 * A subcanvas camera as stored: as if its origin (the frame's top left, board px) were at 0,0. So a
 * moved card (its members move with it) keeps the view.
 */
export const toFrameCamera = (v: Camera, origin: Point): Camera => ({
   x: v.x + origin.x * v.zoom,
   y: v.y + origin.y * v.zoom,
   zoom: v.zoom,
});

/** The live camera of a subcanvas from its stored one (`toFrameCamera`) and its origin now. */
export const fromFrameCamera = (c: Camera, origin: Point): Camera => ({
   x: c.x - origin.x * c.zoom,
   y: c.y - origin.y * c.zoom,
   zoom: c.zoom,
});

type Box = { x: number; y: number; w: number; h: number };

/**
 * A camera the board drives: the board's own or the open subcanvas's (`Board.pushCamera`). Where
 * new elements go, what is on screen, and the zoom keys.
 */
export type CameraTarget = {
   /** The subcanvas it shows (null: the board). */
   frame: string | null;
   /** The canvas point in the middle of the view. */
   center(): Point;
   /**
    * Where a paste goes: the mouse when it is over the board, else the middle of the part of the
    * view no panel covers (default: `center`).
    */
   pasteAt?(): Point;
   /** The canvas box on screen. */
   visible(): Box;
   /** Zooms to fit the elements (Shift+1). */
   fit(): void;
   /** Zooms to 100% (Shift+0). */
   zoom100(): void;
   /** Pans so elements `ids` are on screen, when they are not. */
   reveal(ids: readonly string[]): void;
};

/**
 * The camera that shows `boxes` (canvas px) in the middle of `room` (screen px, from the board's top
 * left; `x`, `y` default 0): as large as fits with `pad` screen px around them (less in a small
 * room: at most a sixth of each side), but no closer than `maxZoom`. Null for no boxes.
 */
export function cameraFor(
   boxes: readonly Box[],
   room: { x?: number; y?: number; w: number; h: number },
   opts: { pad: number; maxZoom: number },
): Camera | null {
   if (!boxes.length) return null;
   const x0 = Math.min(...boxes.map((b) => b.x));
   const y0 = Math.min(...boxes.map((b) => b.y));
   const x1 = Math.max(...boxes.map((b) => b.x + b.w));
   const y1 = Math.max(...boxes.map((b) => b.y + b.h));
   const pad = Math.min(opts.pad, room.w / 6, room.h / 6);
   const zoom = Math.max(
      0.1,
      Math.min(
         opts.maxZoom,
         (room.w - 2 * pad) / Math.max(1, x1 - x0),
         (room.h - 2 * pad) / Math.max(1, y1 - y0),
      ),
   );
   return {
      x: (room.x ?? 0) + room.w / 2 - ((x0 + x1) / 2) * zoom,
      y: (room.y ?? 0) + room.h / 2 - ((y0 + y1) / 2) * zoom,
      zoom,
   };
}

/**
 * The camera, at the same zoom, that centers `boxes` (canvas px) in `room` (screen px, from the
 * board's top left), when they are not all inside `room` with `pad` screen px to spare; null when
 * they are (no pan) or there are none.
 */
export function panToShow(
   cam: Camera,
   boxes: readonly Box[],
   room: { x: number; y: number; w: number; h: number },
   pad: number,
): Camera | null {
   if (!boxes.length) return null;
   const x0 = Math.min(...boxes.map((b) => b.x)) * cam.zoom + cam.x;
   const y0 = Math.min(...boxes.map((b) => b.y)) * cam.zoom + cam.y;
   const x1 = Math.max(...boxes.map((b) => b.x + b.w)) * cam.zoom + cam.x;
   const y1 = Math.max(...boxes.map((b) => b.y + b.h)) * cam.zoom + cam.y;
   const inside =
      x0 >= room.x + pad &&
      y0 >= room.y + pad &&
      x1 <= room.x + room.w - pad &&
      y1 <= room.y + room.h - pad;
   if (inside) return null;
   return {
      x: cam.x + room.x + room.w / 2 - (x0 + x1) / 2,
      y: cam.y + room.y + room.h / 2 - (y0 + y1) / 2,
      zoom: cam.zoom,
   };
}

/** The canvas point at the middle of the board on screen (where a paste goes). */
export function viewCenter(
   rf: { screenToFlowPosition: (p: { x: number; y: number }) => { x: number; y: number } },
   el: HTMLElement | null,
) {
   const r = el?.getBoundingClientRect();
   return r
      ? rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
      : { x: 0, y: 0 };
}
