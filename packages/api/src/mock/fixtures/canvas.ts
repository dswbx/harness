import type { MockTransport } from "../mock";

/** The terminal element's tab (tab 1 is the Session's first, made on the first list). */
const TERMINAL_ID = 2;

const taskCard = (id: string, taskId: string, x: number, y: number, w = 240, h = 64) => ({
   id,
   type: "task",
   x,
   y,
   w,
   h,
   style: {},
   createdAt: 1764000011000,
   createdBy: "user",
   taskId,
});

/**
 * A made-up board for the canvas Frontend's fixture Session (`frontend/canvas.json`): one element of
 * each type (two html elements: a card and one with no background), two pins (one resolved) and
 * task cards.
 */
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
      {
         id: "n1",
         type: "note",
         x: 700,
         y: 20,
         w: 320,
         h: 220,
         style: {},
         createdAt: 1764000005000,
         createdBy: "user",
         path: "canvas/note-route.md",
      },
      {
         id: "i1",
         type: "image",
         x: 80,
         y: 330,
         w: 320,
         h: 200,
         style: {},
         createdAt: 1764000006000,
         createdBy: "user",
         path: "canvas/files/lake-sketch.png",
         naturalW: 640,
         naturalH: 400,
         crop: null,
      },
      {
         id: "f1",
         type: "file",
         x: 440,
         y: 400,
         w: 240,
         h: 64,
         style: {},
         createdAt: 1764000007000,
         createdBy: "user",
         path: "canvas/files/packing-list.pdf",
         name: "packing-list.pdf",
         size: 48213,
         mime: "application/pdf",
      },
      {
         id: "k1",
         type: "terminal",
         x: 760,
         y: 330,
         w: 480,
         h: 260,
         style: {},
         createdAt: 1764000008000,
         createdBy: "user",
         terminalId: TERMINAL_ID,
      },
      {
         id: "h1",
         type: "html",
         x: 80,
         y: 640,
         w: 360,
         h: 200,
         style: {},
         createdAt: 1764000008500,
         createdBy: "user",
         path: "canvas/html-distances.html",
         fit: "height",
      },
      {
         id: "h2",
         type: "html",
         x: 500,
         y: 640,
         w: 220,
         h: 120,
         style: {},
         createdAt: 1764000008600,
         createdBy: "user",
         path: "canvas/html-camp-badge.html",
         frame: "none",
      },
      {
         id: "b1",
         type: "brace",
         x: 330,
         y: 80,
         w: 24,
         h: 120,
         style: { color: "orange", strokeWidth: "s", size: "s" },
         createdAt: 1764000008700,
         createdBy: "user",
         facing: "right",
         label: "Day one",
      },
      {
         id: "ic1",
         type: "icon",
         x: 560,
         y: 450,
         w: 48,
         h: 48,
         style: { color: "green", strokeWidth: "s", size: "s" },
         createdAt: 1764000008800,
         createdBy: "user",
         name: "tent",
         label: "Camp",
      },
      {
         id: "p1",
         type: "pin",
         x: 280,
         y: 56,
         w: 24,
         h: 24,
         style: {},
         createdAt: 1764000009000,
         createdBy: "user",
         threadId: "trip-side-1",
         anchor: { element: "r1" },
         title: "How long is day 1?",
      },
      {
         id: "p2",
         type: "pin",
         x: 690,
         y: 486,
         w: 24,
         h: 24,
         style: {},
         createdAt: 1764000010000,
         createdBy: "user",
         threadId: "trip-side-2",
         anchor: { x: 690, y: 510 },
         title: "Does the list have a stove?",
      },
      // Task cards (ADR 0041). The Trip board's own tasks: t22 -> t23 -> t25 (follow-up) and
      // t22 -> t24 (t24 also follows t23).
      taskCard("tc7", "t22", 80, 900),
      taskCard("tc8", "t23", 420, 900),
      taskCard("tc9", "t25", 760, 900),
      taskCard("tc10", "t24", 760, 1020),
      // External cards (tasks of other Sessions): the chain t13 -> t14 -> t3 -> t4 (t4 also
      // follows t2, which has no card), a small card and a deleted task.
      taskCard("tc1", "t13", 80, 1200),
      taskCard("tc2", "t14", 420, 1200),
      taskCard("tc3", "t3", 760, 1200),
      taskCard("tc4", "t4", 1100, 1200),
      taskCard("tc5", "t15", 420, 1340, 170, 48),
      taskCard("tc6", "t39", 80, 1340),
   ],
};

/** The note `n1`'s Markdown file in `panels/`. */
const ROUTE_NOTE = `## Route

- Day 1: town to the lake, 42 km
- Day 2: around the lake, 30 km
- Day 3: back on the river path

Camp spots: north shore, east bay.
`;

/** The html element `h1`'s file: a small chart drawn with the board's colors. */
const DISTANCES_HTML = `<div style="padding: 12px 14px">
<div style="font-weight: 600; margin-bottom: 8px">Distance per day</div>
<div id="bars"></div>
</div>
<script>
const days = [["Day 1", 42, "--cv-blue"], ["Day 2", 30, "--cv-green"], ["Day 3", 36, "--cv-orange"]];
document.getElementById("bars").innerHTML = days.map(([d, km, c]) =>
  '<div style="display:flex;align-items:center;gap:8px;margin:4px 0">' +
  '<span style="width:48px;color:var(--muted-foreground)">' + d + '</span>' +
  '<span style="height:14px;border-radius:4px;width:' + km * 5 + 'px;background:var(' + c + ')"></span>' +
  '<span>' + km + ' km</span></div>').join("");
</script>`;

/** The html element `h2`'s file: a badge with no background of its own (`frame: "none"`). */
const CAMP_BADGE_HTML = `<div style="height: 100vh; display: grid; place-items: center">
<svg width="200" height="100" viewBox="0 0 200 100">
<path d="M20 90 L60 20 L100 90 Z" fill="none" stroke="var(--cv-violet)" stroke-width="4"/>
<text x="112" y="62" fill="var(--foreground)" font-size="20" font-family="sans-serif">Camp</text>
</svg>
</div>`;

/** The image `i1`: a made-up sketch, drawn as SVG (the mock has no PNG encoder). */
const LAKE_SKETCH = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">
<rect width="640" height="400" fill="#bfdbfe"/>
<path d="M0 220 L140 120 L260 210 L380 100 L520 200 L640 140 L640 400 L0 400 Z" fill="#4d7c0f"/>
<ellipse cx="330" cy="300" rx="230" ry="60" fill="#2563eb"/>
<path d="M90 300 L130 240 L170 300 Z" fill="#f97316"/>
<circle cx="540" cy="70" r="34" fill="#fde047"/>
</svg>`;

/** The side chats of the pins: [thread id, question, reply, resolved]. */
const SIDE_CHATS: [string, string, string, boolean][] = [
   [
      "trip-side-1",
      "How long is day 1?",
      "About 42 km with one long climb before the lake. Plan five to six hours with breaks.",
      false,
   ],
   [
      "trip-side-2",
      "Does the list have a stove?",
      "Yes: a small gas stove and two cartridges are on page 2 of the packing list.",
      true,
   ],
];

/** A canvas Session with a small board. */
export function seedCanvas(mock: MockTransport): void {
   const sid = "mock-canvas";
   mock.addSession(sid, "Trip board", "canvas", false, "/Users/me/trips");
   const s = mock.sessions.at(-1)!;
   s.created_ms = Date.now() - 3 * 3600e3;
   s.updated_ms = Date.now() - 1800e3;
   mock.frontendFiles.set(sid, new Map([["canvas.json", `${JSON.stringify(BOARD, null, 2)}\n`]]));
   mock.panelFiles.set(
      sid,
      new Map([
         ["canvas/note-route.md", ROUTE_NOTE],
         ["canvas/html-distances.html", DISTANCES_HTML],
         ["canvas/html-camp-badge.html", CAMP_BADGE_HTML],
      ]),
   );
   mock.addedFiles.set(`${sid}/canvas/files/lake-sketch.png`, {
      mime: "image/svg+xml",
      data: btoa(LAKE_SKETCH),
   });
   mock.addedFiles.set(`${sid}/canvas/files/packing-list.pdf`, {
      mime: "application/pdf",
      data: "",
   });
   // The terminal element's tab is open in this run.
   const tabs = mock.tabs(sid);
   while (tabs.next < TERMINAL_ID) tabs.ids.push(++tabs.next);

   // A Codex-style mode option: a new side chat's mode picker has values (it starts in Read-only).
   mock.emit(sid, {
      type: "ConfigOptionsChanged",
      options: [
         {
            id: "mode",
            name: "Mode",
            category: "mode",
            type: "select",
            currentValue: "auto",
            options: [
               { value: "read-only", name: "Read-only" },
               { value: "auto", name: "Auto" },
               { value: "full", name: "Full access" },
            ],
         },
      ],
   });

   // The Master Chat: one Turn.
   mock.emit(sid, {
      type: "TurnStarted",
      turn_id: "t-trip-1",
      text: "Plan a three-day bike trip around the lake.",
   });
   mock.emit(sid, {
      type: "AgentMessageChunk",
      text: "Day 1 rides from town to the lake camp, day 2 goes around the lake, and day 3 comes back on the river path. I put the route in a note on the board.",
   });
   mock.emit(sid, { type: "TurnEnded", turn_id: "t-trip-1", stop_reason: "end_turn" });

   // The pins' side chats, one resolved.
   for (const [id, question, reply, resolved] of SIDE_CHATS) {
      mock.emit(sid, { type: "ThreadStarted", agent_id: "codex", main: false }, id);
      mock.emit(
         sid,
         { type: "AgentSessionStarted", acp_session_id: `acp-${id}`, boundary: "initial" },
         id,
      );
      mock.emit(sid, { type: "TurnStarted", turn_id: `t-${id}`, text: question }, id);
      mock.emit(sid, { type: "AgentMessageChunk", text: reply }, id);
      mock.emit(sid, { type: "TurnEnded", turn_id: `t-${id}`, stop_reason: "end_turn" }, id);
      if (resolved) mock.emit(sid, { type: "SideThreadResolved", resolved: true }, id);
   }
   // Spread over the Session's life, oldest first.
   const log = mock.logs.get(sid)!;
   const start = s.created_ms;
   log.forEach((e, i) => {
      e.ts_ms = start + (i * (s.updated_ms - start)) / log.length;
   });
}
