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
