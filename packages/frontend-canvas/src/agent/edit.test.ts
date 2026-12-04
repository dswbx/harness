import { describe, expect, it } from "vitest";
import { groupOps } from "../doc/groups";
import { DEFAULT_STYLE } from "../doc/look";
import { makeBrace, makeIcon } from "../doc/make";
import { applyOps } from "../doc/ops";
import { type CanvasDoc, type CanvasElement, TASK_CARD_LIMITS } from "../doc/schema";
import { editSchema } from "../tools";
import { EditError, editAnswer, planEdit } from "./edit";

const rect = (id: string, x = 0, style = {}): CanvasElement => ({
   id,
   type: "rect",
   x,
   y: 0,
   w: 100,
   h: 50,
   style,
   createdAt: 1,
   createdBy: "user",
   label: id,
});
const doc: CanvasDoc = {
   version: 1,
   elements: [rect("a"), rect("b", 300, { color: "blue", fill: "semi" })],
};
const plan = (ops: unknown[], d = doc) => planEdit(d, { ops }, "thread-1", 42);
const run = (ops: unknown[], d = doc) => applyOps(d, plan(ops, d).ops).doc;
const find = (d: CanvasDoc, id: string) =>
   d.elements.find((e) => e.id === id) as Record<string, unknown>;

describe("canvas_edit task card size", () => {
   it("create and update hold w and h to the card limits", () => {
      const L = TASK_CARD_LIMITS;
      const p = planEdit(
         doc,
         { ops: [{ op: "create", type: "task", x: 0, y: 0, taskId: "t1", w: 900, h: 300 }] },
         "thread-1",
         42,
         undefined,
         undefined,
         new Set(["t1"]),
      );
      const d = applyOps(doc, p.ops).doc;
      const id = p.created[0]!.id;
      expect(find(d, id)).toMatchObject({ w: L.maxW, h: L.maxH });
      const small = run([{ op: "update", id, set: { w: 10, h: 5 } }], d);
      expect(find(small, id)).toMatchObject({ w: L.minW, h: L.minH });
      const onlyW = run([{ op: "update", id, set: { w: 9999 } }], d);
      expect(find(onlyW, id)).toMatchObject({ w: L.maxW, h: L.maxH });
   });
});

describe("canvas_edit", () => {
   it("creates elements with defaults, the Thread as author, and refs later ops can use", () => {
      const p = plan([
         { op: "create", type: "rect", ref: "box", x: 10, y: 20, label: "Hi" },
         { op: "create", type: "text", ref: "t", x: 0, y: 200, text: "one\ntwo" },
         { op: "create", type: "arrow", ref: "ar", from: { element: "box" }, to: { element: "a" } },
         { op: "move", ids: ["box"], dx: 5, dy: 0 },
      ]);
      const [box, t, ar] = p.created;
      expect(p.created.map((c) => c.ref)).toEqual(["box", "t", "ar"]);
      const d = applyOps(doc, p.ops).doc;
      expect(find(d, box!.id)).toMatchObject({
         x: 15,
         y: 20,
         w: 160,
         h: 110,
         label: "Hi",
         createdBy: "thread-1",
         createdAt: 42,
      });
      expect(find(d, t!.id)).toMatchObject({
         w: 0,
         fontSize: 22,
         weight: "normal",
         align: "start",
         h: 63,
      });
      expect(find(d, ar!.id)).toMatchObject({
         from: { element: box!.id },
         to: { element: "a" },
         heads: "end",
         bend: 0,
      });
      expect((find(d, ar!.id).w as number) + (find(d, ar!.id).h as number)).toBeGreaterThan(0);
      expect(p.summary).toBe("+3 elements");
      expect(JSON.parse(editAnswer(p))).toEqual({
         summary: "+3 elements",
         refs: { box: box!.id, t: t!.id, ar: ar!.id },
         created: [box!.id, t!.id, ar!.id],
      });
   });

   it("updates fields, merges style, connects, reorders and deletes", () => {
      const d = run([
         { op: "update", id: "b", set: { label: "B2", style: { color: "red" } } },
         { op: "create", type: "arrow", ref: "ar", from: { x: 0, y: 0 }, to: { x: 50, y: 50 } },
         { op: "connect", id: "ar", to: { element: "b" } },
         { op: "reorder", ids: ["a"], to: "front" },
         { op: "delete", ids: ["ar"] },
      ]);
      expect(find(d, "b")).toMatchObject({ label: "B2", style: { color: "red", fill: "semi" } });
      expect(d.elements.map((e) => e.id)).toEqual(["b", "a"]);
   });

   it("re-measures a text whose content changed", () => {
      const text: CanvasElement = {
         id: "t",
         type: "text",
         x: 0,
         y: 0,
         w: 0,
         h: 34,
         style: {},
         createdAt: 1,
         createdBy: "user",
         text: "x",
         fontSize: 22,
         weight: "normal",
         align: "start",
         measured: { w: 20, h: 34 },
      };
      const p = plan([{ op: "update", id: "t", set: { text: "a\nb" } }], {
         version: 1,
         elements: [text],
      });
      expect(p.ops).toEqual([
         { op: "update", id: "t", patch: { text: "a\nb", h: 63 }, unset: ["measured"] },
      ]);
   });

   it("rejects the whole call with the op's index when any op is invalid", () => {
      const bad: [unknown[], RegExp][] = [
         [[{ op: "fly" }], /^op 0: unknown op "fly"/],
         [[{ op: "move", ids: ["a"], dx: 1 }], /^op 0 \(move\): .*dy/],
         [
            [
               { op: "create", type: "rect", x: 0, y: 0 },
               { op: "create", type: "rect", y: 0 },
            ],
            /^op 1 \(create\): a rect needs x and y/,
         ],
         [
            [{ op: "create", type: "text", x: 0, y: 0, label: "no" }],
            /label cannot be set on a text/,
         ],
         [[{ op: "create", type: "arrow", from: { x: 0, y: 0 } }], /an arrow needs from and to/],
         [
            [{ op: "create", type: "arrow", from: { element: "zz" }, to: { x: 0, y: 0 } }],
            /no element zz/,
         ],
         [[{ op: "create", type: "rect", ref: "a", x: 0, y: 0 }], /ref a is the id of an element/],
         [
            [
               { op: "create", type: "rect", ref: "r", x: 0, y: 0 },
               { op: "create", type: "rect", ref: "r", x: 0, y: 0 },
            ],
            /ref r is used twice/,
         ],
         [[{ op: "update", id: "a", set: {} }], /set is empty/],
         [[{ op: "update", id: "a", set: { bend: 3 } }], /bend cannot be set on a rect/],
         [
            [
               { op: "move", ids: ["a"], dx: 1, dy: 1 },
               { op: "delete", ids: ["nope"] },
            ],
            /^op 1 \(delete\): no element nope\. Nothing was changed\.$/,
         ],
         [[{ op: "connect", id: "a", to: { x: 0, y: 0 } }], /a is not an arrow/],
         [[{ op: "move", ids: ["a"], dx: 1, dy: 1, extra: true }], /^op 0 \(move\)/],
      ];
      for (const [ops, msg] of bad) {
         expect(() => plan(ops), JSON.stringify(ops)).toThrow(EditError);
         expect(() => plan(ops)).toThrow(msg);
      }
   });

   it("creates a note with its file to make, and moves notes and terminals but not their content", () => {
      const p = plan([
         { op: "create", type: "note", ref: "n", x: 0, y: 300, markdown: "# Plan" },
         { op: "update", id: "n", set: { w: 400 } },
      ]);
      expect(p.files).toHaveLength(1);
      const { path, content } = p.files[0]!;
      expect(content).toBe("# Plan");
      expect(path).toMatch(/^canvas\/note-[a-z0-9]+\.md$/);
      const d = applyOps(doc, p.ops).doc;
      expect(find(d, p.created[0]!.id)).toMatchObject({
         type: "note",
         path,
         x: 0,
         y: 300,
         w: 400,
         h: 220,
         createdBy: "thread-1",
      });
      expect(JSON.parse(editAnswer(p, (x) => `/s/panels/${x}`)).files).toEqual({
         [p.created[0]!.id]: { path, absPath: `/s/panels/${path}` },
      });
      expect(() => plan([{ op: "create", type: "rect", x: 0, y: 0, markdown: "x" }])).toThrow(
         /markdown is for notes/,
      );
      expect(() => plan([{ op: "create", type: "note", x: 0, y: 0, label: "x" }])).toThrow(
         /label cannot be set on a note/,
      );
      expect(
         editSchema.validate({ ops: [{ op: "create", type: "terminal", x: 0, y: 0 }] }).valid,
      ).toBe(false);
   });

   it("creates html elements with their file, and writes files on update", () => {
      const p = plan([
         {
            op: "create",
            type: "html",
            ref: "h",
            x: 10,
            y: 20,
            html: "<p>Heron</p>",
            frame: "none",
            fit: "height",
         },
      ]);
      expect(p.files).toEqual([
         { path: expect.stringMatching(/^canvas\/html-[a-z0-9]+\.html$/), content: "<p>Heron</p>" },
      ]);
      const path = p.files[0]!.path;
      const d = applyOps(doc, p.ops).doc;
      const id = p.created[0]!.id;
      expect(find(d, id)).toMatchObject({
         type: "html",
         path,
         w: 400,
         h: 300,
         frame: "none",
         fit: "height",
      });
      expect(JSON.parse(editAnswer(p)).files).toEqual({ [id]: { path } });

      // Only the text: no op, one write.
      const w = plan([{ op: "update", id, set: { html: "<p>Egret</p>" } }], d);
      expect(w.ops).toEqual([]);
      expect(w.writes).toEqual([{ path, content: "<p>Egret</p>" }]);
      expect(w.summary).toBe("wrote 1 file");
      // Fields and text together.
      const f = plan([{ op: "update", id, set: { frame: "card", fit: "none", html: "x" } }], d);
      expect(f.ops).toEqual([{ op: "update", id, patch: { frame: "card", fit: "none" } }]);
      expect(f.writes).toHaveLength(1);

      const n = plan([{ op: "create", type: "note", ref: "n", x: 0, y: 0, frame: "none" }]);
      const nd = applyOps(doc, n.ops).doc;
      const nid = n.created[0]!.id;
      expect(find(nd, nid)).toMatchObject({ frame: "none" });
      expect(plan([{ op: "update", id: nid, set: { markdown: "# Kite" } }], nd).writes).toEqual([
         { path: n.files[0]!.path, content: "# Kite" },
      ]);

      expect(() => plan([{ op: "create", type: "note", x: 0, y: 0, html: "x" }])).toThrow(
         /html is for html elements/,
      );
      expect(() => plan([{ op: "update", id: nid, set: { html: "x" } }], nd)).toThrow(
         /html cannot be set on a note/,
      );
      expect(() => plan([{ op: "update", id: "a", set: { frame: "none" } }])).toThrow(
         /frame cannot be set on a rect/,
      );
      expect(() => plan([{ op: "update", id: nid, set: { fit: "height" } }], nd)).toThrow(
         /fit cannot be set on a note/,
      );
   });

   it("resizes images (not their content); files only move", () => {
      const base = { y: 0, w: 192, h: 192, style: {}, createdAt: 1, createdBy: "user" as const };
      const d: CanvasDoc = {
         version: 1,
         elements: [
            {
               ...base,
               id: "i",
               type: "image",
               x: 0,
               path: "a.png",
               naturalW: 192,
               naturalH: 192,
               crop: null,
            },
            {
               ...base,
               id: "f",
               type: "file",
               x: 300,
               path: "a.pdf",
               name: "a.pdf",
               size: 1,
               mime: "application/pdf",
            },
         ],
      };
      const out = run(
         [
            { op: "update", id: "i", set: { x: 10, y: 283, w: 120, h: 120 } },
            { op: "move", ids: ["f"], dx: 5, dy: 0 },
         ],
         d,
      );
      expect(find(out, "i")).toMatchObject({ x: 10, y: 283, w: 120, h: 120, path: "a.png" });
      expect(find(out, "f")).toMatchObject({ x: 305, w: 192, h: 192 });
      expect(() => plan([{ op: "update", id: "f", set: { w: 80 } }], d)).toThrow(
         /a file cannot be changed/,
      );
      expect(() => plan([{ op: "update", id: "i", set: { label: "x" } }], d)).toThrow(
         /label cannot be set on a image/,
      );
   });

   it("its schema (what the core checks) takes every op shape and refuses others", () => {
      const ok = {
         ops: [
            { op: "create", type: "ellipse", ref: "e", x: 0, y: 0, style: { color: "green" } },
            { op: "update", id: "e", set: { x: 4 } },
            { op: "move", ids: ["e"], dx: 1, dy: 2 },
            { op: "connect", id: "ar", from: { element: "e" } },
            { op: "delete", ids: ["e"] },
            { op: "reorder", ids: ["e"], to: 0 },
         ],
      };
      expect(editSchema.validate(ok).valid).toBe(true);
      expect(editSchema.validate({ ops: [] }).valid).toBe(false);
      expect(editSchema.validate({ ops: [{ op: "create", type: "star", x: 0, y: 0 }] }).valid).toBe(
         false,
      );
      expect(
         editSchema.validate({ ops: [{ op: "update", id: "a", set: { color: "red" } }] }).valid,
      ).toBe(false);
   });
});

describe("canvas_edit groups", () => {
   const three: CanvasDoc = { version: 1, elements: [rect("a"), rect("b", 300), rect("c", 600)] };

   it("group gives the same document as the user's action, and returns the Group id", () => {
      const p = plan([{ op: "group", ids: ["a", "c"], ref: "g" }], three);
      const gid = p.groups[0]!.id;
      expect(p.groups[0]!.ref).toBe("g");
      expect(JSON.parse(editAnswer(p))).toMatchObject({ groups: [gid], refs: { g: gid } });
      const viaAgent = applyOps(three, p.ops).doc;
      const viaUser = applyOps(three, groupOps(three, ["a", "c"], gid).ops).doc;
      expect(viaAgent).toEqual(viaUser);
      expect(viaAgent.elements.map((e) => e.id)).toEqual(["b", "a", "c"]);
   });

   it("ungroup by id or ref, in one call with group", () => {
      const d = run(
         [
            { op: "group", ids: ["a", "b"], ref: "g" },
            { op: "ungroup", group: "g" },
         ],
         three,
      );
      expect(d.elements.every((e) => !("groups" in e))).toBe(true);
      const grouped = run([{ op: "group", ids: ["a", "b"] }], three);
      const gid = (grouped.elements.find((e) => e.id === "a") as { groups: string[] }).groups[0]!;
      const out = run([{ op: "ungroup", group: gid }], grouped);
      expect(out.elements.every((e) => !("groups" in e))).toBe(true);
   });

   it("fails clearly: one id, unknown element, unknown group", () => {
      expect(() => plan([{ op: "group", ids: ["a"] }], three)).toThrow(EditError);
      expect(() => plan([{ op: "group", ids: ["a", "zz"] }], three)).toThrow(/no element zz/);
      expect(() => plan([{ op: "ungroup", group: "nope" }], three)).toThrow(/no group nope/);
   });
});

describe("brace and icon through canvas_edit", () => {
   const icons = new Set(["database", "server", "circle-check"]);
   const planWith = (ops: unknown[], d = doc) => planEdit(d, { ops }, "thread-1", 42, icons);
   const made = (p: ReturnType<typeof planEdit>) =>
      (p.ops[0] as { element: CanvasElement }).element as unknown as Record<string, unknown>;
   const rest = (e: Record<string, unknown>) => ({ ...e, id: 0, createdAt: 0, createdBy: 0 });
   const style = { color: DEFAULT_STYLE.color, strokeWidth: DEFAULT_STYLE.strokeWidth, size: "m" };

   it("creates a brace equal to the user's (facing from the box unless given)", () => {
      const box = { x: 10, y: 20, w: 28, h: 140 };
      const user = makeBrace(box, DEFAULT_STYLE, { label: "Phase" });
      const agent = made(
         planWith([{ op: "create", type: "brace", ...box, label: "Phase", style }]),
      );
      expect(rest(agent)).toEqual(rest(user as never));
      expect(agent).toMatchObject({ facing: "right", createdBy: "thread-1" });
      expect(
         made(planWith([{ op: "create", type: "brace", x: 0, y: 0, w: 200, h: 20 }])),
      ).toMatchObject({ facing: "down", w: 200, h: 20 });
      expect(
         made(
            planWith([
               { op: "create", type: "brace", x: 0, y: 0, facing: "left", labelAt: "center" },
            ]),
         ),
      ).toMatchObject({ facing: "left", labelAt: "center", w: 28, h: 140 });
   });

   it("creates an icon equal to the user's, square, default 48", () => {
      const user = makeIcon("database", { x: 5, y: 6, size: 48 }, DEFAULT_STYLE, { label: "DB" });
      const agent = made(
         planWith([
            { op: "create", type: "icon", x: 5, y: 6, name: "database", label: "DB", style },
         ]),
      );
      expect(rest(agent)).toEqual(rest(user as never));
      expect(
         made(planWith([{ op: "create", type: "icon", x: 0, y: 0, name: "server", w: 80 }])),
      ).toMatchObject({ w: 80, h: 80 });
      expect(
         made(planWith([{ op: "create", type: "icon", x: 0, y: 0, name: "server", h: 30 }])),
      ).toMatchObject({ w: 30, h: 30 });
   });

   it("fails with a clear error for an unknown or missing icon name, or a non-square size", () => {
      expect(() => planWith([{ op: "create", type: "icon", x: 0, y: 0, name: "databse" }])).toThrow(
         /^op 0 \(create\): unknown icon "databse": use a Lucide icon name in kebab-case/,
      );
      expect(() => planWith([{ op: "create", type: "icon", x: 0, y: 0, name: "data" }])).toThrow(
         /similar: database/,
      );
      expect(() => planWith([{ op: "create", type: "icon", x: 0, y: 0 }])).toThrow(/needs a name/);
      expect(() =>
         planWith([{ op: "create", type: "icon", x: 0, y: 0, name: "server", w: 40, h: 50 }]),
      ).toThrow(/icon is square/);
      expect(() => planWith([{ op: "create", type: "brace", x: 0, y: 0, name: "server" }])).toThrow(
         /name cannot be set on a brace/,
      );
   });

   it("updates facing, labelAt, name and a square size", () => {
      const d = run(
         [
            { op: "create", type: "brace", ref: "br", x: 0, y: 0 },
            { op: "create", type: "icon", ref: "ic", x: 0, y: 100, name: "server" },
            { op: "update", id: "br", set: { facing: "up", labelAt: "bottom", label: "x" } },
            { op: "update", id: "ic", set: { name: "database", w: 64, labelAt: "right" } },
         ],
         doc,
      );
      const [br, ic] = d.elements.slice(2) as unknown as Record<string, unknown>[];
      expect(br).toMatchObject({ facing: "up", labelAt: "bottom", label: "x" });
      expect(ic).toMatchObject({ name: "database", w: 64, h: 64, labelAt: "right" });
      expect(() => planWith([{ op: "update", id: "a", set: { name: "nope" } }])).toThrow(
         /name cannot be set on a rect/,
      );
   });
});
