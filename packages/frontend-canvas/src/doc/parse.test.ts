import { describe, expect, it } from "vitest";
import { isDetached } from "./comment";
import v1 from "./fixtures/v1.json?raw";
import v1Comments from "./fixtures/v1-comments.json?raw";
import v1Diff from "./fixtures/v1-diff.json?raw";
import v1Frames from "./fixtures/v1-frames.json?raw";
import v1Groups from "./fixtures/v1-groups.json?raw";
import v1Html from "./fixtures/v1-html.json?raw";
import v1Links from "./fixtures/v1-links.json?raw";
import v1Nested from "./fixtures/v1-nested-frames.json?raw";
import v1Runs from "./fixtures/v1-runs.json?raw";
import v1Shapes from "./fixtures/v1-shapes.json?raw";
import v1Tasks from "./fixtures/v1-tasks.json?raw";
import { emptyDoc, parse, serialize } from "./parse";
import { pinSpot } from "./pin";
import { runsOf } from "./runs";
import { type CanvasDoc, ELEMENT_SCHEMAS } from "./schema";

const doc = (elements: unknown[], version: unknown = 1) => JSON.stringify({ version, elements });
const rect = {
   id: "r1",
   type: "rect",
   x: 0,
   y: 0,
   w: 10,
   h: 10,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: "",
};

describe("parse", () => {
   it("loads the committed v1 file (old data must keep loading)", () => {
      const r = parse(v1);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      expect(r.doc.elements.find((e) => e.id === "t1")?.measured).toEqual({ w: 260, h: 58 });
      // Written before `frame` existed: notes have none (drawn on a card).
      expect(r.doc.elements.find((e) => e.id === "n1")).not.toHaveProperty("frame");
   });

   it("loads html elements and frame (still version 1: the fields are additive)", () => {
      const r = parse(v1Html);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      expect(r.doc.elements.map((e) => [e.type, "frame" in e ? e.frame : undefined])).toEqual([
         ["note", "none"],
         ["html", undefined],
         ["html", "none"],
      ]);
      expect(r.doc.elements.find((e) => e.id === "h2")).toMatchObject({ fit: "height" });
      expect(parse(serialize(r.doc))).toEqual(r);
   });

   it("reads diff elements: a live scope and a commit", () => {
      const r = parse(v1Diff);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.elements).toMatchObject([
         { type: "diff", scope: "uncommitted" },
         { type: "diff", scope: "commit", sha: "a1b2c3d4e5f6", title: "a1b2c3d Add a garden bed" },
      ]);
      expect(parse(serialize(r.doc))).toEqual(r);
   });

   it("loads runs (additive: still version 1), round-trips and keeps runs that do not match", () => {
      const r = parse(v1Runs);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      expect(r.doc.elements.find((e) => e.id === "r1")).toMatchObject({
         runs: [{ text: "Cart service " }, { text: "v2", bold: true, size: "s" }],
      });
      // The older build's edit: its runs no longer match the label, they stay in the document.
      const e1 = r.doc.elements.find((e) => e.id === "e1")!;
      expect(runsOf(e1)).toBeUndefined();
      expect(e1).toHaveProperty("runs");
      expect(parse(serialize(r.doc))).toEqual(r);
   });

   it("loads documents written before runs (no field) and rejects a bad run", () => {
      const r = parse(v1);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.elements.every((e) => !("runs" in e))).toBe(true);
      expect(parse(doc([{ ...rect, runs: [{ text: "" }] }])).ok).toBe(false);
      expect(parse(doc([{ ...rect, runs: [{ text: "a", size: "huge" }] }])).ok).toBe(false);
   });

   it("the fixtures cover every element type", () => {
      const types = [v1, v1Html, v1Links, v1Shapes, v1Frames, v1Tasks, v1Diff, v1Comments].flatMap(
         (t) => {
            const r = parse(t);
            return r.ok ? r.doc.elements.map((e) => e.type) : [];
         },
      );
      expect(new Set(types)).toEqual(new Set(Object.keys(ELEMENT_SCHEMAS)));
   });

   it("loads comments (additive: still version 1), one on a gone element detached at its spot", () => {
      const r = parse(v1Comments);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      const comments = r.doc.elements.filter((e) => e.type === "comment");
      expect(comments.map((c) => [c.id, c.messages.length, c.resolved])).toEqual([
         ["comment1", 2, false],
         ["comment2", 1, true],
         ["comment3", 1, false],
         ["comment4", 1, false],
      ]);
      expect(comments.map((c) => isDetached(r.doc, c))).toEqual([false, false, false, true]);
      const dangling = comments[3]!;
      expect(pinSpot(r.doc, dangling)).toEqual({ x: 600, y: 50 });
      expect(parse(serialize(r.doc))).toEqual(r);
      // A comment needs a message, and a message needs text.
      const bad = JSON.parse(v1Comments);
      bad.elements[1].messages = [];
      expect(parse(JSON.stringify(bad)).ok).toBe(false);
      const bad2 = JSON.parse(v1Comments);
      bad2.elements[1].messages[0].text = "";
      expect(parse(JSON.stringify(bad2)).ok).toBe(false);
      const bad3 = JSON.parse(v1Comments);
      delete bad3.elements[1].resolved;
      expect(parse(JSON.stringify(bad3)).ok).toBe(false);
   });

   it("loads nested frames (frameId on a frame is additive: still version 1)", () => {
      const r = parse(v1Nested);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      expect(r.doc.elements.find((e) => e.id === "f_inner")).toMatchObject({ frameId: "f_outer" });
      expect(parse(serialize(r.doc))).toEqual(r);
   });

   it("loads braces and icons (additive: older fixtures have none, and labelAt is optional)", () => {
      const r = parse(v1Shapes);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      expect(
         r.doc.elements.map((e) => [
            e.type,
            "facing" in e ? e.facing : "name" in e ? e.name : null,
            "labelAt" in e ? e.labelAt : undefined,
         ]),
      ).toEqual([
         ["brace", "right", undefined],
         ["brace", "up", "center"],
         ["icon", "database", undefined],
         ["icon", "no-such-icon", "left"],
      ]);
      expect(parse(serialize(r.doc))).toEqual(r);
      // A brace needs its facing and an icon its name.
      const bad = JSON.parse(v1Shapes);
      delete bad.elements[0].facing;
      expect(parse(JSON.stringify(bad)).ok).toBe(false);
      const bad2 = JSON.parse(v1Shapes);
      bad2.elements[2].name = "";
      expect(parse(JSON.stringify(bad2)).ok).toBe(false);
   });

   it("loads link elements: a card with its preview, a chip, a page that could not be read", () => {
      const r = parse(v1Links);
      if (!r.ok) throw new Error(r.error);
      const links = r.doc.elements.filter((e) => e.type === "link");
      expect(
         links.map((e) => [e.id, e.display, e.preview?.title ?? e.preview?.error ?? null]),
      ).toEqual([
         ["link1", "card", "Growing tomatoes on a balcony"],
         ["link2", "link", null],
         ["link3", "card", "could not read the page: HTTP 404"],
      ]);
      expect(parse(serialize(r.doc))).toEqual(r);
      // Written before a chip had its own text and icon: no label and no icon (the short URL, auto icon).
      for (const e of links) {
         expect(e.label).toBeUndefined();
         expect(e.icon).toBeUndefined();
      }
   });

   it("keeps a link chip's label and icon, and any icon name (an unknown one draws the auto icon)", () => {
      const r = parse(v1Links);
      if (!r.ok) throw new Error(r.error);
      const doc = {
         ...r.doc,
         elements: r.doc.elements.map((e) =>
            e.id === "link2" ? { ...e, label: "Page two", icon: "not-a-lucide-icon" } : e,
         ),
      };
      const again = parse(serialize(doc));
      if (!again.ok) throw new Error(again.error);
      expect(again.doc.elements.find((e) => e.id === "link2")).toMatchObject({
         label: "Page two",
         icon: "not-a-lucide-icon",
      });
   });

   it("loads task cards (additive: no version bump), two cards for one task too", () => {
      const r = parse(v1Tasks);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      expect(r.doc.elements.flatMap((e) => (e.type === "task" ? [[e.id, e.taskId]] : []))).toEqual([
         ["task1", "t1"],
         ["task2", "t2"],
         ["task3", "t3"],
         ["task4", "t39"],
         ["task5", "t2"],
      ]);
      expect(parse(serialize(r.doc))).toEqual(r);
      // A file with no task cards reads and writes as before.
      expect(serialize((parse(v1) as { doc: CanvasDoc }).doc)).toBe(
         serialize(JSON.parse(v1) as CanvasDoc),
      );
      // A task card needs a task id (`t<n>`).
      for (const taskId of [undefined, "", "task-1", 12]) {
         const bad = JSON.parse(v1Tasks);
         bad.elements[1].taskId = taskId;
         expect(parse(JSON.stringify(bad)).ok).toBe(false);
      }
   });

   it("loads documents without groups (written before Groups) and with them, unknown types too", () => {
      const old = parse(v1);
      if (!old.ok) throw new Error(old.error);
      expect(old.doc.elements.every((e) => !("groups" in e))).toBe(true);
      const r = parse(v1Groups);
      if (!r.ok) throw new Error(r.error);
      expect(r.doc.version).toBe(1);
      expect(r.doc.elements.map((e) => (e as { groups?: string[] }).groups)).toEqual([
         ["inner", "outer"],
         ["inner", "outer"],
         ["outer"],
         ["outer"],
      ]);
      expect(parse(serialize(r.doc))).toEqual(r);
      expect(parse(doc([{ ...rect, groups: [1] }])).ok).toBe(false);
   });

   it("round-trips through serialize", () => {
      const r = parse(v1);
      if (!r.ok) throw new Error(r.error);
      expect(parse(serialize(r.doc))).toEqual(r);
      expect(parse(serialize(emptyDoc()))).toEqual({ ok: true, doc: emptyDoc() });
   });

   it("keeps fields it does not know", () => {
      const r = parse(doc([{ ...rect, later: { a: 1 } }]));
      expect(r.ok && (r.doc.elements[0] as unknown as { later: unknown }).later).toEqual({ a: 1 });
   });

   it.each([
      ["not JSON", "{", "not valid JSON"],
      ["not an object", "[]", "not a JSON object"],
      ["no version", JSON.stringify({ elements: [] }), "no valid version"],
      ["a newer version", doc([], 2), "newer app version"],
      ["no elements", JSON.stringify({ version: 1 }), "/"],
      [
         "a type that is not a string",
         doc([{ ...rect, type: 5 }]),
         "/elements/0: unknown element type 5",
      ],
      [
         "an unknown type without box fields",
         doc([{ ...rect, type: "blob", w: undefined }]),
         '/elements/0: unknown element type "blob"',
      ],
      ["a missing field", doc([{ ...rect, label: undefined }]), "/elements/0: rect"],
      [
         "a link with an unknown display",
         doc([{ ...rect, type: "link", url: "https://example.test/", display: "big" }]),
         "/elements/0: link /display",
      ],
      [
         "a link without a url",
         doc([{ ...rect, type: "link", url: "", display: "card" }]),
         "/elements/0: link /url",
      ],
      ["a wrong field", doc([{ ...rect, w: -1 }]), "/elements/0: rect /w"],
      [
         "a bad frame",
         doc([{ ...rect, type: "html", path: "canvas/a.html", frame: "glass" }]),
         "/elements/0: html /frame",
      ],
      ["a duplicate id", doc([rect, rect]), "/elements/1: duplicate id r1"],
      [
         "a bad arrow end",
         doc([{ ...rect, type: "arrow", from: {}, to: { x: 0, y: 0 }, bend: 0, heads: "end" }]),
         "/elements/0: arrow",
      ],
   ])("refuses %s", (_, text, error) => {
      const r = parse(text);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toContain(error);
   });
});
