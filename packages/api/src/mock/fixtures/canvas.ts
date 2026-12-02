import type { MockTransport } from "../mock";

/** A made-up board for the canvas Frontend's fixture Session (`frontend/canvas.json`). */
const BOARD = {
   version: 1,
   elements: [
      {
         id: "r1",
         type: "rect",
         x: 80,
         y: 80,
         w: 200,
         h: 120,
         style: { color: "blue", fill: "semi", strokeWidth: "s", size: "m" },
         createdAt: 1764000000000,
         createdBy: "user",
         label: "Bike trip",
      },
      {
         id: "e1",
         type: "ellipse",
         x: 420,
         y: 60,
         w: 180,
         h: 140,
         style: { color: "green", fill: "none", strokeWidth: "m", size: "s" },
         createdAt: 1764000001000,
         createdBy: "user",
         label: "Lake camp",
      },
      {
         id: "t1",
         type: "text",
         x: 80,
         y: 250,
         w: 260,
         h: 34,
         style: { color: "white" },
         createdAt: 1764000002000,
         createdBy: "user",
         text: "Pack the tent, two maps and a pump.",
         fontSize: 16,
         weight: "normal",
         align: "start",
      },
      {
         id: "a1",
         type: "arrow",
         x: 286,
         y: 132,
         w: 128,
         h: 10,
         style: { color: "white", strokeWidth: "s" },
         createdAt: 1764000003000,
         createdBy: "user",
         from: { element: "r1" },
         to: { element: "e1" },
         bend: 0,
         heads: "end",
         label: "day 1",
      },
      {
         id: "a2",
         type: "arrow",
         x: 520,
         y: 206,
         w: 200,
         h: 100,
         style: { color: "orange", strokeWidth: "s" },
         createdAt: 1764000004000,
         createdBy: "user",
         from: { element: "e1" },
         to: { x: 720, y: 300 },
         bend: 40,
         heads: "end",
         label: "",
      },
   ],
};

/** A canvas Session with a small board. */
export function seedCanvas(mock: MockTransport): void {
   const sid = "mock-canvas";
   mock.addSession(sid, "Trip board", "canvas", false, "/Users/me/trips");
   const s = mock.sessions.at(-1)!;
   s.created_ms = Date.now() - 3 * 3600e3;
   s.updated_ms = Date.now() - 1800e3;
   mock.frontendFiles.set(sid, new Map([["canvas.json", `${JSON.stringify(BOARD, null, 2)}\n`]]));
}
