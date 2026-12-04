import { describe, expect, it } from "vitest";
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

   it("gives frames their name, member count and card; members their frameId (only a real one)", () => {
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
         card: { w: 240, h: 120 },
      });
      expect(by("a").frameId).toBe("f1");
      expect(by("c").frameId).toBe("f2");
      // An id that names no frame is read as absent.
      expect(by("d")).not.toHaveProperty("frameId");
      // Found by name; a collapsed frame's area is its card.
      expect(ids(JSON.parse(canvasGet(d, { query: "trip f2" })))).toEqual(["f2"]);
      expect(ids(JSON.parse(canvasGet(d, { area: { x: 1300, y: 0, w: 10, h: 10 } })))).toEqual([]);
   });

   it("its schema refuses unknown or wrong arguments", () => {
      expect(getSchema.validate({ ids: ["a"], query: "x" }).valid).toBe(true);
      expect(getSchema.validate({ idz: ["a"] }).valid).toBe(false);
      expect(getSchema.validate({ area: { x: 0, y: 0, w: 0, h: 5 } }).valid).toBe(false);
      expect(getSchema.validate({ ids: [] }).valid).toBe(false);
   });
});
