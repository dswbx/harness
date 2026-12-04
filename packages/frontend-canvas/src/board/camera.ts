import { codec, type Stored, storedValue } from "@harness/api";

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

/** Where the user last looked at the Session's board (null: never), per Session and per webview. */
export function cameraStore(sessionId: string): Stored<Camera | null> {
   let s = stores.get(sessionId);
   if (!s) {
      s = storedValue<Camera | null>({
         key: `harness.canvas.view.${sessionId}`,
         scope: { session: sessionId },
         parse: codec.json(isCamera, null),
         sync: false,
      });
      stores.set(sessionId, s);
   }
   return s;
}

type Box = { x: number; y: number; w: number; h: number };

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
