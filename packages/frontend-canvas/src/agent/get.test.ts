import type { TaskDep, TaskStatus, TaskSummary } from "@harness/api";
import { describe, expect, it } from "vitest";
import v1Frames from "../doc/fixtures/v1-frames.json?raw";
import { makeTaskCard } from "../doc/make";
import { parse } from "../doc/parse";
import type { CanvasDoc, CanvasElement } from "../doc/schema";
import { getSchema } from "../tools";
import { CONTENT_MAX_CHARS, canvasGet } from "./get";

const base = { style: {}, createdAt: 1, createdBy: "user" };
const rect = (id: string, x: number, y: number, label = ""): CanvasElement => ({
   ...base,
   id,
   type: "rect",
   x,
   y,
   w: 100,
   h: 50,
   label,
});
const doc: CanvasDoc = {
   version: 1,
   elements: [
      rect("a", 0, 0, "Lisbon"),
      rect("b", 300, 0, "Porto"),
      {
         ...base,
         id: "t",
         type: "text",
         x: 0,
         y: 200,
         w: 0,
         h: 30,
         text: "Day trip to lisbon coast",
         fontSize: 22,
         weight: "normal",
         align: "start",
         measured: { w: 260, h: 30 },
      },
      {
         ...base,
         id: "ar",
         type: "arrow",
         x: 0,
         y: 0,
         w: 0,
         h: 0,
         from: { element: "a" },
         to: { element: "b" },
         bend: 0,
         heads: "end",
         label: "",
      },
      {
         ...base,
         id: "p",
         type: "pin",
         x: 900,
         y: 900,
         w: 20,
         h: 20,
         threadId: "thread-7",
         anchor: { x: 900, y: 900 },
         title: "Budget",
      },
   ],
};
const get = (input: object, max?: number) => JSON.parse(canvasGet(doc, input, max));
const ids = (r: { elements: { id: string }[] }) => r.elements.map((e) => e.id);

describe("canvas_get", () => {
   it("with no arguments gives every element, its fields, and the board's bounds", () => {
      const r = get({});
      expect(ids(r)).toEqual(["a", "b", "t", "ar", "p"]);
      expect(r.total).toBe(5);
      // The pin's tip is at its point: its body is above it.
      expect(r.bounds).toEqual({ x: 0, y: 0, w: 924, h: 900 });
      expect(r.elements[2].measured).toEqual({ w: 260, h: 30 });
      expect(r.elements[4].threadId).toBe("thread-7");
      expect(r.cut).toBeUndefined();
   });

   it("gives a pin on an element where it is now, with its thread and anchor", () => {
      const pinned = {
         ...doc,
         elements: [
            ...doc.elements,
            {
               ...base,
               id: "q",
               type: "pin" as const,
               x: 0,
               y: 0,
               w: 24,
               h: 24,
               threadId: "thread-8",
               anchor: { element: "b" },
               title: "Porto?",
            },
         ],
      };
      const [q] = JSON.parse(canvasGet(pinned, { ids: ["q"] })).elements;
      expect(q).toMatchObject({ threadId: "thread-8", anchor: { element: "b" } });
      // b is 100 wide at x 300, y 0: the pin's tip is at its top right corner.
      expect({ x: q.x, y: q.y }).toEqual({ x: 400, y: -24 });
      expect(ids(JSON.parse(canvasGet(pinned, { area: { x: 405, y: -20, w: 5, h: 5 } })))).toEqual([
         "q",
      ]);
   });

   it("lists the arrows bound to an element", () => {
      const [a] = get({ ids: ["a"] }).elements;
      expect(a.arrows).toEqual([{ id: "ar", from: { element: "a" }, to: { element: "b" } }]);
   });

   it("filters by ids (reporting unknown ones), area and query, all together", () => {
      expect(get({ ids: ["b", "zz"] })).toMatchObject({ matched: 1, missing: ["zz"] });
      // Touching counts: b starts at x 300.
      expect(ids(get({ area: { x: 150, y: 0, w: 150, h: 30 } }))).toEqual(["b", "ar"]);
      expect(ids(get({ area: { x: 2000, y: 2000, w: 10, h: 10 } }))).toEqual([]);
      expect(ids(get({ query: "LISBON" }))).toEqual(["a", "t"]);
      expect(ids(get({ query: "budget" }))).toEqual(["p"]);
      expect(ids(get({ query: "lisbon", area: { x: 0, y: 100, w: 50, h: 200 } }))).toEqual(["t"]);
   });

   it("cuts a long answer and says so", () => {
      const r = get({}, 500);
      expect(r.elements.length).toBeLessThan(5);
      expect(r.matched).toBe(5);
      expect(r.cut).toMatch(/^Showing \d of 5 elements/);
   });

   it("gives a note its file's absolute path and finds it by its text", () => {
      const note: CanvasElement = {
         ...base,
         id: "n",
         type: "note",
         x: 0,
         y: 600,
         w: 320,
         h: 220,
         path: "canvas/note-a.md",
      };
      const notes = {
         abs: (p: string) => `/s/panels/${p}`,
         text: (p: string) => (p === "canvas/note-a.md" ? "# Ferry times" : undefined),
      };
      const d = { ...doc, elements: [...doc.elements, note] };
      const r = JSON.parse(canvasGet(d, { query: "ferry" }, undefined, undefined, notes));
      expect(r.elements).toEqual([{ ...note, absPath: "/s/panels/canvas/note-a.md" }]);
      // Without the text (not read), a note is not found by a query.
      expect(JSON.parse(canvasGet(d, { query: "ferry" })).matched).toBe(0);
   });

   it("gives html content when asked (cut when long) and its script errors", () => {
      const html: CanvasElement = {
         ...base,
         id: "h",
         type: "html",
         x: 0,
         y: 900,
         w: 400,
         h: 300,
         path: "canvas/html-a.html",
      };
      const long = `<p>${"gull ".repeat(CONTENT_MAX_CHARS)}</p>`;
      const notes = {
         abs: (p: string) => `/s/panels/${p}`,
         text: () => long,
         errors: (id: string) => (id === "h" ? ["TypeError: x is null"] : undefined),
      };
      const d = { ...doc, elements: [html] };
      const r = JSON.parse(canvasGet(d, { content: true }, 100_000, undefined, notes));
      expect(r.elements[0]).toMatchObject({
         absPath: "/s/panels/canvas/html-a.html",
         contentCut: true,
         errors: ["TypeError: x is null"],
      });
      expect(r.elements[0].content).toHaveLength(CONTENT_MAX_CHARS);
      expect(JSON.parse(canvasGet(d, { query: "gull" }, 100_000, undefined, notes)).matched).toBe(
         1,
      );
   });

   it("gives frames their name and member count, a subcanvas its card; members their frameId (only a real one)", () => {
      const frame = (id: string, x: number, collapsed?: boolean): CanvasElement => ({
         ...base,
         id,
         type: "frame",
         x,
         y: 0,
         w: 600,
         h: 300,
         name: `Trip ${id}`,
         ...(collapsed ? { collapsed } : {}),
      });
      const d: CanvasDoc = {
         version: 1,
         elements: [
            frame("f1", 0),
            frame("f2", 1000, true),
            { ...rect("a", 20, 20, "Lisbon"), frameId: "f1" },
            { ...rect("b", 120, 20, "Porto"), frameId: "f1" },
            { ...rect("c", 1020, 20, "Faro"), frameId: "f2" },
            { ...rect("d", 3000, 0, "Braga"), frameId: "gone" },
         ],
      };
      const r = JSON.parse(canvasGet(d, {}));
      const by = (id: string) => r.elements.find((e: { id: string }) => e.id === id);
      expect(by("f1")).toEqual({ ...frame("f1", 0), members: 2 });
      expect(by("f2")).toEqual({
         ...frame("f2", 1000, true),
         members: 1,
         subcanvas: true,
         card: { w: 240, h: 120 },
      });
      expect(by("a").frameId).toBe("f1");
      // A member of a subcanvas is not on the board: not in the answer, total or bounds.
      expect(by("c")).toBeUndefined();
      expect(r.total).toBe(5);
      // An id that names no frame is read as absent.
      expect(by("d")).not.toHaveProperty("frameId");
      // Found by name; a collapsed frame's area is its card.
      expect(ids(JSON.parse(canvasGet(d, { query: "trip f2" })))).toEqual(["f2"]);
      expect(ids(JSON.parse(canvasGet(d, { area: { x: 1300, y: 0, w: 10, h: 10 } })))).toEqual([]);
      // Nor found by area or query; by id it is missing, with its subcanvas.
      expect(ids(JSON.parse(canvasGet(d, { area: { x: 1020, y: 20, w: 10, h: 10 } })))).toEqual([
         "f2",
      ]);
      expect(ids(JSON.parse(canvasGet(d, { query: "faro" })))).toEqual([]);
      const r2 = JSON.parse(canvasGet(d, { ids: ["c", "a", "zz"] }));
      expect(ids(r2)).toEqual(["a"]);
      expect(r2.missing).toEqual(["c", "zz"]);
      expect(r2.inSubcanvas).toEqual({ c: "f2" });
      expect(r2.hint).toBe(
         'c is in subcanvas f2 (a collapsed frame), not on the board: use "in": "f2".',
      );
   });

   it("gives a frame in a frame its frameId; in a subcanvas, inner frames and their members", () => {
      const frame = (id: string, x: number, more: object = {}): CanvasElement =>
         ({
            ...base,
            id,
            type: "frame",
            x,
            y: 0,
            w: 600,
            h: 300,
            name: id,
            ...more,
         }) as CanvasElement;
      const d: CanvasDoc = {
         version: 1,
         elements: [
            frame("o", 0),
            frame("i", 50, { frameId: "o", w: 300, h: 200 }),
            { ...rect("a", 100, 20), frameId: "i" },
            frame("s", 1000, { collapsed: true }),
            frame("sf", 1050, { frameId: "s", w: 300, h: 200 }),
            { ...rect("m", 1100, 20), frameId: "sf" },
            { ...rect("n", 1500, 20), frameId: "s" },
         ],
      };
      const r = JSON.parse(canvasGet(d, {}));
      const by = (x: { elements: { id: string }[] }, id: string) =>
         x.elements.find((e) => e.id === id) as Record<string, unknown>;
      expect(ids(r)).toEqual(["o", "i", "a", "s"]);
      expect(by(r, "o")).not.toHaveProperty("frameId");
      // Members count the content directly in a frame (no frames).
      expect(by(r, "o")).toMatchObject({ members: 0 });
      expect(by(r, "i")).toMatchObject({ frameId: "o", members: 1 });
      expect(by(r, "s")).toMatchObject({ members: 1, subcanvas: true });
      const inside = JSON.parse(canvasGet(d, { in: "s" }));
      expect(ids(inside)).toEqual(["sf", "m", "n"]);
      // The subcanvas is not in its own document: its direct members show no frameId.
      expect(by(inside, "sf")).not.toHaveProperty("frameId");
      expect(by(inside, "sf")).toMatchObject({ x: 50, members: 1 });
      expect(by(inside, "m")).toMatchObject({ x: 100, frameId: "sf" });
      expect(by(inside, "n")).not.toHaveProperty("frameId");
      expect(() => canvasGet(d, { in: "sf" })).toThrow(
         'Frame sf is a frame inside subcanvas s, not a subcanvas: use "in": "s".',
      );
   });

   describe("in a subcanvas (`in`)", () => {
      const f = (id: string, x: number, y: number, collapsed: boolean): CanvasElement => ({
         ...base,
         id,
         type: "frame",
         x,
         y,
         w: 600,
         h: 300,
         name: `Trip ${id}`,
         ...(collapsed ? { collapsed } : {}),
      });
      const arrow = (id: string, from: object, to: object): CanvasElement =>
         ({
            ...base,
            id,
            type: "arrow",
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            from,
            to,
            bend: 0,
            heads: "end",
            label: "",
         }) as CanvasElement;
      // sub (collapsed, at 1000, 500) holds c and d and two arrows; e is on the board, an arrow from
      // e to c crosses the edge (on the board, drawn to the card).
      const d: CanvasDoc = {
         version: 1,
         elements: [
            f("sub", 1000, 500, true),
            f("open", 0, 0, false),
            { ...rect("c", 1020, 520, "Faro"), frameId: "sub" },
            { ...rect("d", 1300, 700, "Lagos"), frameId: "sub" },
            { ...arrow("cd", { element: "c" }, { element: "d" }), frameId: "sub" },
            { ...arrow("pt", { element: "c" }, { x: 1100, y: 900 }), frameId: "sub" },
            rect("e", 3000, 0, "Braga"),
            arrow("ec", { element: "e" }, { element: "c" }),
         ],
      };
      const read = (input: object) => JSON.parse(canvasGet(d, input as never));

      it("gives only its members, in local coordinates, with the subcanvas", () => {
         const r = read({ in: "sub" });
         expect(r.subcanvas).toEqual({ id: "sub", name: "Trip sub" });
         expect(ids(r)).toEqual(["c", "d", "cd", "pt"]);
         expect(r.total).toBe(4);
         const by = (id: string) => r.elements.find((e: { id: string }) => e.id === id);
         expect(by("c")).toMatchObject({ x: 20, y: 20, label: "Faro" });
         expect(by("d")).toMatchObject({ x: 300, y: 200 });
         // Point ends move with it; bound ends follow their elements.
         expect(by("pt")).toMatchObject({ from: { element: "c" }, to: { x: 100, y: 400 } });
         // Its frame is not in its document: members show no frameId.
         expect(by("c")).not.toHaveProperty("frameId");
         // The arrow from the board is not inside.
         expect(by("c").arrows.map((a: { id: string }) => a.id)).toEqual(["cd", "pt"]);
         expect(r.bounds.x).toBe(20);
      });

      it("applies ids, area and query inside it", () => {
         expect(ids(read({ in: "sub", area: { x: 0, y: 0, w: 50, h: 50 } }))).toContain("c");
         expect(ids(read({ in: "sub", area: { x: 0, y: 0, w: 50, h: 50 } }))).not.toContain("d");
         expect(ids(read({ in: "sub", query: "lagos" }))).toEqual(["d"]);
         const r = read({ in: "sub", ids: ["d", "e"] });
         expect(ids(r)).toEqual(["d"]);
         expect(r.missing).toEqual(["e"]);
         expect(r).not.toHaveProperty("inSubcanvas");
      });

      it("the board leaves its members out, but keeps an arrow that crosses its edge", () => {
         const r = read({});
         expect(ids(r)).toEqual(["sub", "open", "e", "ec"]);
         // The crossing arrow ends at the card: the board's bounds do not reach the hidden member.
         const ec = r.elements.find((e: { id: string }) => e.id === "ec");
         expect(ec.to).toEqual({ element: "c" });
      });

      it("fails for an in that is no subcanvas", () => {
         expect(() => read({ in: "zz" })).toThrow(
            "No element zz: `in` takes the id of a subcanvas (a collapsed frame).",
         );
         expect(() => read({ in: "e" })).toThrow(
            "Element e is a rect, not a subcanvas: `in` takes the id of a subcanvas (a collapsed frame).",
         );
         expect(() => read({ in: "open" })).toThrow(
            "Frame open is not collapsed, so it is no subcanvas: its members are on the board, leave out `in`.",
         );
         expect(getSchema.validate({ in: "" }).valid).toBe(false);
         expect(getSchema.validate({ in: "sub", ids: ["c"] }).valid).toBe(true);
      });

      it("reads the collapsed frame of a stored v1 board", () => {
         const r = parse(v1Frames);
         if (!r.ok) throw new Error("fixture does not parse");
         const board = JSON.parse(canvasGet(r.doc, {}));
         expect(ids(board)).not.toContain("m_b");
         expect(board.elements.find((e: { id: string }) => e.id === "f_shut")).toMatchObject({
            subcanvas: true,
            collapsed: true,
            members: 1,
         });
         const inside = JSON.parse(canvasGet(r.doc, { in: "f_shut" }));
         expect(inside.subcanvas).toEqual({ id: "f_shut", name: "Later" });
         expect(inside.elements).toEqual([
            expect.objectContaining({ id: "m_b", type: "text", x: 40, y: 40, text: "Soil" }),
         ]);
      });
   });

   it("a task card gives its Task's title, status and open blockers; deps link the returned cards", () => {
      const task = (id: string, title: string, status: TaskStatus, deps: TaskDep[] = []) =>
         ({ id, title, status, deps }) as TaskSummary;
      // Made up: t3 waits on t1 (open) and t2 (done), and follows t4 (no card).
      const tasks = [
         task("t1", "Buy a tent", "todo"),
         task("t2", "Pick the lake", "done"),
         task("t3", "Book the ferry", "in_progress", [
            { id: "t1", kind: "blocks" },
            { id: "t2", kind: "follow_up" },
            { id: "t4", kind: "blocks" },
         ]),
         task("t4", "Pack the stove", "todo"),
      ];
      const c1 = { ...makeTaskCard("t1", 0, 0), id: "c1" };
      const c2 = { ...makeTaskCard("t2", 0, 400), id: "c2" };
      const c3 = { ...makeTaskCard("t3", 600, 0), id: "c3" };
      const gone = { ...makeTaskCard("t9", 600, 400), id: "c9" };
      const d: CanvasDoc = { version: 1, elements: [c1, c2, c3, gone] };
      const r = JSON.parse(canvasGet(d, {}, undefined, undefined, undefined, tasks));
      expect(r.elements[2]).toMatchObject({
         id: "c3",
         taskId: "t3",
         title: "Book the ferry",
         status: "in_progress",
         waitsOn: ["t1", "t4"],
      });
      expect(r.elements[0]).toMatchObject({ title: "Buy a tent", waitsOn: [] });
      expect(r.elements[3].deleted).toMatch(/deleted/);
      expect(r.deps).toEqual([
         { from: "c1", to: "c3", kind: "blocks" },
         { from: "c2", to: "c3", kind: "follow_up" },
      ]);
      // Only lines between returned cards.
      const some = JSON.parse(
         canvasGet(d, { ids: ["c1", "c3"] }, undefined, undefined, undefined, tasks),
      );
      expect(some.deps).toEqual([{ from: "c1", to: "c3", kind: "blocks" }]);
      expect(
         JSON.parse(canvasGet(d, { ids: ["c3"] }, undefined, undefined, undefined, tasks)).deps,
      ).toBeUndefined();
      // `query` matches a task card's live title and its task id.
      const q = (query: string) =>
         JSON.parse(canvasGet(d, { query }, undefined, undefined, undefined, tasks)).elements.map(
            (e: { id: string }) => e.id,
         );
      expect(q("FERRY")).toEqual(["c3"]);
      expect(q("t2")).toEqual(["c2"]);
      // Without the task list: the element fields only.
      const bare = JSON.parse(canvasGet(d, { ids: ["c3"] }));
      expect(bare.elements[0].title).toBeUndefined();
      expect(bare.deps).toBeUndefined();
   });

   it("a task card of a Task outside this Session gets external: true", () => {
      const t = (id: string, origin: string) =>
         ({
            id,
            title: id,
            status: "todo",
            deps: [],
            origin_session_id: origin,
            sessions: [],
         }) as unknown as TaskSummary;
      const d: CanvasDoc = {
         version: 1,
         elements: [
            { ...makeTaskCard("t1", 0, 0), id: "c1" },
            { ...makeTaskCard("t2", 300, 0), id: "c2" },
         ],
      };
      const tasks = [t("t1", "s1"), t("t2", "s2")];
      const r = JSON.parse(canvasGet(d, {}, undefined, undefined, undefined, tasks, "s1"));
      expect(r.elements[0].external).toBeUndefined();
      expect(r.elements[1].external).toBe(true);
      const none = JSON.parse(canvasGet(d, {}, undefined, undefined, undefined, tasks));
      expect(none.elements[1].external).toBeUndefined();
   });

   it("a task card saved outside the card limits gets the size it is drawn at", () => {
      const d: CanvasDoc = {
         version: 1,
         elements: [{ ...makeTaskCard("t1", 0, 0), id: "c1", w: 280, h: 132 }],
      };
      expect(JSON.parse(canvasGet(d, {})).elements[0]).toMatchObject({ w: 280, h: 64 });
   });

   it("its schema refuses unknown or wrong arguments", () => {
      expect(getSchema.validate({ ids: ["a"], query: "x" }).valid).toBe(true);
      expect(getSchema.validate({ idz: ["a"] }).valid).toBe(false);
      expect(getSchema.validate({ area: { x: 0, y: 0, w: 0, h: 5 } }).valid).toBe(false);
      expect(getSchema.validate({ ids: [] }).valid).toBe(false);
   });
});

describe("canvas_get on Linear links", () => {
   const link = (id: string, url: string): CanvasElement => ({
      ...base,
      id,
      type: "link",
      x: 0,
      y: 0,
      w: 320,
      h: 280,
      url,
      display: "card",
   });
   const d: CanvasDoc = {
      version: 1,
      elements: [
         link("l1", "https://linear.app/acme/issue/ACM-7/fix-the-widget"),
         link("l2", "https://example.test/page"),
      ],
   };
   const entry = (key: string) =>
      key === "ACM-7"
         ? ({
              status: "found",
              issue: { title: "Fix the widget", state: { name: "In Progress" } },
           } as never)
         : undefined;

   it("gives key, title and state of a cached issue; other links get nothing", () => {
      const r = JSON.parse(canvasGet(d, {}, undefined, undefined, undefined, null, null, entry));
      expect(r.elements[0].linear).toEqual({
         key: "ACM-7",
         title: "Fix the widget",
         state: "In Progress",
      });
      expect(r.elements[1].linear).toBeUndefined();
   });

   it("gives the key alone when the issue is not known", () => {
      const r = JSON.parse(canvasGet(d, {}));
      expect(r.elements[0].linear).toEqual({ key: "ACM-7" });
   });

   it("gives the relation lines between the returned Linear links", () => {
      const two: CanvasDoc = {
         version: 1,
         elements: [
            link("l1", "https://linear.app/acme/issue/ACM-7/fix-the-widget"),
            link("l3", "https://linear.app/acme/issue/ACM-8/sub"),
         ],
      };
      const parent = (key: string) =>
         key === "ACM-7"
            ? ({
                 status: "found",
                 issue: {
                    title: "Fix the widget",
                    state: { name: "Todo" },
                    children: [{ identifier: "ACM-8", url: "", title: "" }],
                 },
              } as never)
            : undefined;
      const get = (input: object) =>
         JSON.parse(canvasGet(two, input, undefined, undefined, undefined, null, null, parent));
      expect(get({}).linearLinks).toEqual([{ from: "l1", to: "l3", kind: "sub_issue" }]);
      expect(get({ ids: ["l1"] }).linearLinks).toBeUndefined();
   });
});

describe("canvas_get runs", () => {
   const runs = [{ text: "Lis" }, { text: "bon", bold: true }];
   const read = (els: CanvasElement[]) =>
      JSON.parse(canvasGet({ version: 1, elements: els }, {})).elements as Record<
         string,
         unknown
      >[];

   it("gives runs only while they match the text", () => {
      const good = { ...rect("a", 0, 0, "Lisbon"), runs } as CanvasElement;
      const stale = { ...rect("b", 0, 0, "Lisbon, Portugal"), runs } as CanvasElement;
      const [a, b] = read([good, stale]);
      expect(a).toMatchObject({ label: "Lisbon", runs });
      expect(b).toMatchObject({ label: "Lisbon, Portugal" });
      expect(b).not.toHaveProperty("runs");
   });

   it("keeps every field of an element of an unknown type", () => {
      const unknown = { ...base, id: "u", type: "hologram", x: 0, y: 0, w: 1, h: 1, runs };
      const [u] = read([unknown as unknown as CanvasElement]);
      expect(u).toMatchObject({ runs });
   });
});

describe("canvas_get comments", () => {
   const comment = (id: string, anchor: object, resolved = false): CanvasElement => ({
      ...base,
      id,
      type: "comment",
      x: 900,
      y: 476,
      w: 24,
      h: 24,
      anchor: anchor as { element: string },
      messages: [
         { id: `${id}-1`, text: "Bigger title here", at: 2 },
         { id: `${id}-2`, text: "Agreed", at: 3, edited: 4 },
      ],
      resolved,
   });
   const cdoc: CanvasDoc = {
      ...doc,
      elements: [
         ...doc.elements,
         comment("c1", { element: "b" }),
         comment("c2", { element: "gone" }, true),
      ],
   };

   it("reads messages, resolved and detached, with the box where the marker is now", () => {
      const r = JSON.parse(canvasGet(cdoc, { ids: ["c1", "c2"] }));
      const [c1, c2] = r.elements;
      expect(c1).toMatchObject({
         type: "comment",
         anchor: { element: "b" },
         resolved: false,
         detached: false,
         messages: [
            { id: "c1-1", text: "Bigger title here", at: 2 },
            { id: "c1-2", text: "Agreed", at: 3, edited: 4 },
         ],
      });
      // b is 100 wide at x 300, y 0: the marker's tip is at its top right corner.
      expect({ x: c1.x, y: c1.y }).toEqual({ x: 400, y: -24 });
      // Its element is gone: at its own last spot.
      expect(c2).toMatchObject({ resolved: true, detached: true, x: 900, y: 476 });
      expect(r.comments).toContain("the user's");
   });

   it("finds a comment by the text of its messages; no comment note without comments", () => {
      expect(ids(JSON.parse(canvasGet(cdoc, { query: "agreed" })))).toEqual(["c1", "c2"]);
      expect(JSON.parse(canvasGet(cdoc, { ids: ["a"] })).comments).toBeUndefined();
   });
});
