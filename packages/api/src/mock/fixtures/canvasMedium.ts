import type { MockTransport } from "../mock";

// A made-up medium board for profiling the canvas Frontend (`mock-canvas-medium`): three frames of
// labelled shapes joined by arrows, a frame inside a frame, texts, six html elements (one big table), two link cards, an
// image, a note and a pin. About the size and mix of a board in real use, with made-up content only.

const AT = 1764100000000;
const base = (id: string, x: number, y: number, w: number, h: number, frameId?: string) => ({
   id,
   x,
   y,
   w,
   h,
   style: {},
   createdAt: AT,
   createdBy: "user",
   ...(frameId ? { frameId } : {}),
});

const COLORS = ["blue", "green", "violet", "orange", "red", "yellow"] as const;
const TOPICS = ["Garden", "Kitchen", "Library", "Workshop", "Studio", "Pantry", "Porch", "Attic"];

/** Frame `f` at `(fx, fy)`: a 4×3 grid of rects with arrows along each row and down each column. */
function frameBlock(f: number, fx: number, fy: number) {
   const fid = `mf${f}`;
   const out: unknown[] = [
      { ...base(fid, fx, fy, 1040, 560), type: "frame", name: `Room plan ${f + 1}` },
   ];
   const id = (r: number, c: number) => `m${f}-r${r}c${c}`;
   for (let r = 0; r < 3; r++)
      for (let c = 0; c < 4; c++)
         out.push({
            ...base(id(r, c), fx + 40 + c * 250, fy + 60 + r * 170, 180, 100, fid),
            type: "rect",
            style: {
               color: COLORS[(r + c + f) % COLORS.length],
               fill: "semi",
               strokeWidth: "s",
               size: "m",
            },
            label: `${TOPICS[(r * 4 + c + f) % TOPICS.length]} ${r + 1}.${c + 1}`,
         });
   const arrow = (aid: string, from: string, to: string) => ({
      ...base(aid, 0, 0, 0, 0, fid),
      type: "arrow",
      style: { color: "white", strokeWidth: "s" },
      from: { element: from },
      to: { element: to },
      bend: 0,
      heads: "end",
      label: "",
   });
   for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++)
         if ((r + c) % 2 === 0) out.push(arrow(`m${f}-ah${r}${c}`, id(r, c), id(r, c + 1)));
   for (let c = 0; c < 4; c += 2) out.push(arrow(`m${f}-av${c}`, id(0, c), id(1, c)));
   out.push({
      ...base(`m${f}-t`, fx + 40, fy + 520, 400, 30, fid),
      type: "text",
      style: { color: "white" },
      text: `Notes for room plan ${f + 1}: paint first, then shelves.`,
      fontSize: 16,
      weight: "normal",
      align: "start",
   });
   return out;
}

/** A frame inside a frame: two rects in the inner frame, which lies wholly inside the outer one. */
function nestedFrames(fx: number, fy: number) {
   const rect = (id: string, x: number, y: number, label: string) => ({
      ...base(id, x, y, 180, 100, "mf3-in"),
      type: "rect",
      style: { color: "blue", fill: "semi", strokeWidth: "s", size: "m" },
      label,
   });
   return [
      { ...base("mf3", fx, fy, 560, 320), type: "frame", name: "Whole house" },
      {
         ...base("mf3-in", fx + 40, fy + 60, 480, 220, "mf3"),
         type: "frame",
         name: "Ground floor",
      },
      rect("m3-r0", fx + 60, fy + 100, "Hall"),
      rect("m3-r1", fx + 300, fy + 100, "Kitchen"),
   ];
}

const html = (id: string, x: number, y: number, w: number, h: number, path: string) => ({
   ...base(id, x, y, w, h),
   type: "html",
   path,
});

const BOARD = {
   version: 1,
   elements: [
      ...frameBlock(0, 0, 0),
      ...frameBlock(1, 1120, 0),
      ...frameBlock(2, 0, 640),
      ...nestedFrames(0, 1280),
      ...[0, 1, 2, 3].map((i) => ({
         ...base(`m-text${i}`, 1120, 680 + i * 50, 420, 34),
         type: "text",
         style: { color: "white" },
         text: `Open question ${i + 1}: which room gets the big lamp?`,
         fontSize: 16,
         weight: i === 0 ? "bold" : "normal",
         align: "start",
      })),
      ...[0, 1, 2, 3, 4].map((i) =>
         html(`m-html${i}`, 1120 + i * 210, 900, 190, 120, `canvas/html-medium-card${i}.html`),
      ),
      html("m-html-table", 2200, 0, 640, 900, "canvas/html-medium-table.html"),
      ...[0, 1].map((i) => ({
         ...base(`m-link${i}`, 1660 + i * 300, 660, 280, 200),
         type: "link",
         url: `https://example.com/room-ideas/${i + 1}`,
         display: "card",
         preview: {
            title: `Room ideas ${i + 1}`,
            description: "Made-up page about shelves, lamps and paint.",
            siteName: "example.com",
            fetchedAt: AT,
         },
      })),
      {
         ...base("m-image", 2200, 940, 320, 200),
         type: "image",
         path: "canvas/files/medium-sketch.png",
         naturalW: 640,
         naturalH: 400,
         crop: null,
      },
      { ...base("m-note", 2560, 940, 280, 220), type: "note", path: "canvas/note-medium.md" },
      {
         ...base("m-pin", 0, 0, 0, 0),
         type: "pin",
         threadId: "medium-side-1",
         anchor: { element: "m0-r0c0" },
         title: "Which paint?",
      },
   ],
};

const CARD_HTML = (
   i: number,
) => `<div style="padding:12px;font:14px system-ui;color:var(--cv-blue)">
<b>Budget ${i + 1}</b><div style="font-size:28px">${(i + 2) * 120} €</div>
</div>`;

/** A big html element: a styled table of 200 made-up rows, like a report the Agent wrote. */
const TABLE_HTML = `<style>
body{font:13px system-ui;margin:0;padding:12px}
table{border-collapse:collapse;width:100%}
td,th{border-bottom:1px solid #8884;padding:4px 6px;text-align:left}
tr:nth-child(even){background:#8881}
</style>
<h2>Room plan items</h2>
<table><tr><th>#</th><th>Room</th><th>Item</th><th>Cost</th><th>Status</th></tr>
${Array.from(
   { length: 200 },
   (_, i) =>
      `<tr><td>${i + 1}</td><td>${TOPICS[i % TOPICS.length]}</td><td>Item ${i + 1}: shelf, lamp or paint</td><td>${(i * 37) % 500} €</td><td>${i % 3 ? "open" : "done"}</td></tr>`,
).join("\n")}
</table>`;

const NOTE = `# Room plan

- Paint the porch first
- Then the shelves in the library
- Buy two lamps
`;

const SKETCH = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">
<rect width="640" height="400" fill="#fde68a"/>
<rect x="80" y="120" width="200" height="200" fill="#b45309"/>
<rect x="340" y="80" width="220" height="240" fill="#2563eb"/>
</svg>`;

/** A canvas Session with a medium board, for profiling. */
export function seedCanvasMedium(mock: MockTransport): void {
   const sid = "mock-canvas-medium";
   mock.addSession(sid, "Room board", "canvas", false, "/Users/me/rooms");
   const s = mock.sessions.at(-1)!;
   s.created_ms = Date.now() - 5 * 3600e3;
   s.updated_ms = Date.now() - 3600e3;
   mock.frontendFiles.set(sid, new Map([["canvas.json", `${JSON.stringify(BOARD, null, 2)}\n`]]));
   mock.panelFiles.set(
      sid,
      new Map([
         ["canvas/note-medium.md", NOTE],
         ["canvas/html-medium-table.html", TABLE_HTML],
         ...[0, 1, 2, 3, 4].map(
            (i) => [`canvas/html-medium-card${i}.html`, CARD_HTML(i)] as [string, string],
         ),
      ]),
   );
   mock.addedFiles.set(`${sid}/canvas/files/medium-sketch.png`, {
      mime: "image/svg+xml",
      data: btoa(SKETCH),
   });
   mock.emit(sid, { type: "TurnStarted", turn_id: "t-room-1", text: "Plan the rooms." });
   mock.emit(sid, { type: "AgentMessageChunk", text: "I put a plan for each room on the board." });
   mock.emit(sid, { type: "TurnEnded", turn_id: "t-room-1", stop_reason: "end_turn" });
   const tid = "medium-side-1";
   mock.emit(sid, { type: "ThreadStarted", agent_id: "codex", main: false }, tid);
   mock.emit(
      sid,
      { type: "AgentSessionStarted", acp_session_id: `acp-${tid}`, boundary: "initial" },
      tid,
   );
   mock.emit(sid, { type: "TurnStarted", turn_id: `t-${tid}`, text: "Which paint?" }, tid);
   mock.emit(sid, { type: "AgentMessageChunk", text: "A light grey for the porch." }, tid);
   mock.emit(sid, { type: "TurnEnded", turn_id: `t-${tid}`, stop_reason: "end_turn" }, tid);
}
