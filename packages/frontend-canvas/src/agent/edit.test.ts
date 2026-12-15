import { describe, expect, it } from "vitest";
import { expandOps, subcanvasDoc } from "../doc/frames";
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

describe("canvas_edit diff", () => {
   it("creates a diff (uncommitted by default, or a commit), changes its scope, drops the commit with it", () => {
      const p = plan([
         { op: "create", type: "diff", ref: "d", x: 0, y: 0 },
         {
            op: "create",
            type: "diff",
            ref: "c",
            x: 600,
            y: 0,
            h: 44,
            scope: "commit",
            sha: "a1b2c3d",
         },
      ]);
      const d = applyOps(doc, p.ops).doc;
      const [dId, cId] = p.created.map((c) => c.id);
      expect(find(d, dId!)).toMatchObject({ type: "diff", scope: "uncommitted", w: 560, h: 480 });
      expect(find(d, cId!)).toMatchObject({ scope: "commit", sha: "a1b2c3d", h: 44 });
      const back = run([{ op: "update", id: cId, set: { scope: "all" } }], d);
      expect(find(back, cId!).scope).toBe("all");
      expect(find(back, cId!)).not.toHaveProperty("sha");
   });

   it("refuses a commit scope without sha and a sha on another scope", () => {
      for (const ops of [
         [{ op: "create", type: "diff", x: 0, y: 0, scope: "commit" }],
         [{ op: "create", type: "diff", x: 0, y: 0, sha: "a1b2c3d" }],
      ])
         expect(() => plan(ops), JSON.stringify(ops)).toThrow(EditError);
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

describe("frames through canvas_edit", () => {
   const frame = (id: string, x: number, collapsed?: boolean): CanvasElement => ({
      id,
      type: "frame",
      x,
      y: -50,
      w: 400,
      h: 200,
      style: {},
      createdAt: 1,
      createdBy: "user",
      name: id,
      ...(collapsed ? { collapsed } : {}),
   });
   // f1 holds a; f2 (collapsed) holds c; b is loose.
   const framed: CanvasDoc = {
      version: 1,
      elements: [
         frame("f1", -50),
         frame("f2", 1000, true),
         { ...rect("a"), frameId: "f1" },
         rect("b", 600),
         { ...rect("c", 1050), frameId: "f2" },
      ],
   };
   const frameOf = (d: CanvasDoc, id: string) => find(d, id).frameId;
   const plan2 = (input: { ops: unknown[]; in?: string }, d = framed) =>
      planEdit(d, input, "thread-1", 42);
   const run2 = (input: { ops: unknown[]; in?: string }, d = framed) =>
      applyOps(d, plan2(input, d).ops).doc;

   it("creates a frame like the frame tool: defaults, and what lies wholly inside joins", () => {
      const p = plan([{ op: "create", type: "frame", ref: "f", x: -20, y: -20, w: 200, h: 100 }]);
      const id = p.created[0]!.id;
      const d = applyOps(doc, p.ops).doc;
      expect(find(d, id)).toMatchObject({
         type: "frame",
         name: "Frame",
         x: -20,
         y: -20,
         w: 200,
         h: 100,
         createdBy: "thread-1",
         createdAt: 42,
      });
      expect(find(d, id)).not.toHaveProperty("collapsed");
      expect(frameOf(d, "a")).toBe(id);
      expect(frameOf(d, "b")).toBeUndefined();
      expect(p.summary).toBe("+1 element, edited 1");
      // One change: its inverse gives the board back.
      expect(applyOps(d, applyOps(doc, p.ops).inverse).doc).toEqual(doc);

      const big = run([
         { op: "create", type: "frame", x: 0, y: 0, name: "Ideas", collapsed: true },
      ]);
      expect(big.elements[2]).toMatchObject({ w: 480, h: 320, name: "Ideas", collapsed: true });
   });

   it("puts a new element in the open frame its center is in, unless frameId says otherwise", () => {
      const p = plan(
         [
            { op: "create", type: "rect", ref: "in", x: 0, y: 0, w: 50, h: 50 },
            { op: "create", type: "rect", ref: "out", x: 0, y: 0, w: 50, h: 50, frameId: "" },
            { op: "create", type: "rect", ref: "hid", x: 1050, y: 0, w: 50, h: 50 },
            { op: "create", type: "frame", ref: "nf", x: 2000, y: 0 },
            { op: "create", type: "text", ref: "t", x: 0, y: 0, text: "x", frameId: "nf" },
            { op: "create", type: "rect", ref: "z", x: 0, y: 0, frameId: null },
         ],
         framed,
      );
      const d = applyOps(framed, p.ops).doc;
      const [inId, outId, hidId, nf, t, z] = p.created.map((c) => c.id);
      expect(frameOf(d, inId!)).toBe("f1");
      expect(frameOf(d, outId!)).toBeUndefined();
      expect(frameOf(d, z!)).toBeUndefined();
      // A collapsed frame takes nothing by place.
      expect(frameOf(d, hidId!)).toBeUndefined();
      expect(frameOf(d, t!)).toBe(nf);
   });

   it("sets and removes frameId on update; refuses it for ids that are not frames", () => {
      const d = run(
         [
            { op: "update", id: "b", set: { frameId: "f1" } },
            { op: "update", id: "a", set: { frameId: null } },
         ],
         framed,
      );
      expect(frameOf(d, "b")).toBe("f1");
      expect(find(d, "a")).not.toHaveProperty("frameId");
      // Already there: no change.
      expect(plan([{ op: "update", id: "a", set: { frameId: "f1" } }], framed).ops).toEqual([]);

      const bad: [unknown[], RegExp][] = [
         [[{ op: "update", id: "a", set: { frameId: "b" } }], /frameId b is not a frame/],
         [[{ op: "update", id: "a", set: { frameId: "zz" } }], /frameId zz is not a frame/],
         [[{ op: "update", id: "f1", set: { frameId: "f2" } }], /frameId f2 is a subcanvas/],
         [
            [{ op: "update", id: "a", set: { collapsed: true } }],
            /collapsed cannot be set on a rect/,
         ],
         [[{ op: "create", type: "rect", x: 0, y: 0, name: "x" }], /name cannot be set on a rect/],
         // A subcanvas takes no board element: its space is its own.
         [
            [{ op: "update", id: "b", set: { frameId: "f2" } }],
            /frameId f2 is a subcanvas \(a collapsed frame\): make new elements in it with "in": "f2"/,
         ],
         [[{ op: "create", type: "rect", x: 0, y: 0, frameId: "f2" }], /frameId f2 is a subcanvas/],
      ];
      for (const [ops, msg] of bad)
         expect(() => plan(ops, framed), JSON.stringify(ops)).toThrow(msg);
   });

   it("renames, collapses and opens a frame; a new box changes who is in it", () => {
      const d = run(
         [
            { op: "update", id: "f1", set: { name: "Week 1", collapsed: true } },
            { op: "update", id: "f2", set: { collapsed: false } },
         ],
         framed,
      );
      expect(find(d, "f1")).toMatchObject({ name: "Week 1", collapsed: true });
      expect(find(d, "f2")).not.toHaveProperty("collapsed");

      // Grown to the right over b: b joins. Then moved off a by update: a leaves (a move would carry it).
      const grown = run([{ op: "update", id: "f1", set: { w: 800 } }], framed);
      expect(frameOf(grown, "b")).toBe("f1");
      const off = run([{ op: "update", id: "f1", set: { x: 500 } }], grown);
      expect(frameOf(off, "a")).toBeUndefined();
      expect(frameOf(off, "b")).toBe("f1");
   });

   it("moved elements join the frame they land in; a moved frame keeps its members", () => {
      const d = run(
         [
            { op: "move", ids: ["b"], dx: -580, dy: 0 },
            { op: "move", ids: ["a"], dx: 2000, dy: 0 },
         ],
         framed,
      );
      expect(frameOf(d, "b")).toBe("f1");
      expect(frameOf(d, "a")).toBeUndefined();

      // update x, y refits too, unless the same op names the frame.
      expect(frameOf(run([{ op: "update", id: "b", set: { x: 0 } }], framed), "b")).toBe("f1");
      expect(
         frameOf(run([{ op: "update", id: "b", set: { x: 0, frameId: "" } }], framed), "b"),
      ).toBeUndefined();

      // The frame carries a; b, now under it, stays out (only the moved ids are placed).
      const carried = run([{ op: "move", ids: ["f1", "a"], dx: 600, dy: 0 }], framed);
      expect(find(carried, "a")).toMatchObject({ x: 600, frameId: "f1" });
      expect(frameOf(carried, "b")).toBeUndefined();
      // A member of a subcanvas is moved with `in`, and stays in it (it is not on the board).
      expect(
         frameOf(run2({ in: "f2", ops: [{ op: "move", ids: ["c"], dx: 5000, dy: 0 }] }), "c"),
      ).toBe("f2");
   });

   it("puts links and files in a frame by update; a file changes nothing else", () => {
      const link = { ...(rect("l", 600) as object), type: "link" } as unknown as CanvasElement;
      const file = {
         ...(rect("fl", 900) as object),
         type: "file",
         path: "a.pdf",
         name: "a.pdf",
         size: 1,
         mime: "application/pdf",
      } as unknown as CanvasElement;
      const d: CanvasDoc = {
         version: 1,
         elements: [
            ...framed.elements,
            { ...link, url: "https://example.test", display: "card" } as CanvasElement,
            file,
         ],
      };
      expect(frameOf(run([{ op: "update", id: "l", set: { frameId: "f1" } }], d), "l")).toBe("f1");
      expect(frameOf(run([{ op: "update", id: "fl", set: { frameId: "f1" } }], d), "fl")).toBe(
         "f1",
      );
      expect(() => plan([{ op: "update", id: "fl", set: { x: 3 } }], d)).toThrow(
         /a file cannot be changed/,
      );
      // A link is edited like other elements (its box, label and icon).
      expect(find(run([{ op: "update", id: "l", set: { x: 3 } }], d), "l")).toMatchObject({ x: 3 });
   });

   describe("in a subcanvas (`in`)", () => {
      // f2 (collapsed) is at 1000, -50: c at 1050, 0 is at 50, 50 inside it.
      const local = (d: CanvasDoc) => subcanvasDoc(d, "f2").elements;

      it("takes local x, y and points, and puts new elements in the subcanvas", () => {
         const p = plan2({
            in: "f2",
            ops: [
               { op: "create", type: "rect", ref: "r", x: 10, y: 20 },
               {
                  op: "create",
                  type: "arrow",
                  ref: "ar",
                  from: { element: "c" },
                  to: { x: 300, y: 100 },
               },
               { op: "update", id: "c", set: { x: 100 } },
               { op: "connect", id: "ar", to: { x: 5, y: 6 } },
               { op: "update", id: "r", set: { y: 70 } },
            ],
         });
         const d = applyOps(framed, p.ops).doc;
         const [r, ar] = p.created.map((c) => c.id);
         expect(find(d, r!)).toMatchObject({ x: 1010, y: 20, frameId: "f2" });
         expect(find(d, ar!)).toMatchObject({ frameId: "f2", to: { x: 1005, y: -44 } });
         expect(find(d, "c")).toMatchObject({ x: 1100, frameId: "f2" });
         // As the Agent reads it back with `in`: the same local numbers.
         expect(local(d).find((e) => e.id === r)).toMatchObject({ x: 10, y: 70 });
         expect(local(d).find((e) => e.id === ar)).toMatchObject({ to: { x: 5, y: 6 } });
         expect(local(d).map((e) => e.id)).toEqual(["c", r, ar]);
         // Nothing else moved.
         expect(find(d, "f2")).toEqual(find(framed, "f2"));
         expect(find(d, "a")).toEqual(find(framed, "a"));
      });

      it("reaches only its members and the refs of the call", () => {
         const p = plan2({
            in: "f2",
            ops: [
               { op: "create", type: "rect", ref: "r", x: 10, y: 20 },
               { op: "group", ids: ["c", "r"], ref: "g" },
               { op: "ungroup", group: "g" },
               { op: "move", ids: ["r"], dx: 5, dy: 0 },
               { op: "delete", ids: ["r"] },
            ],
         });
         // Made, grouped, ungrouped, moved and deleted: the board is as before.
         expect(applyOps(framed, p.ops).doc).toEqual(framed);
         const bad: [object, RegExp][] = [
            [
               { op: "update", id: "a", set: { x: 1 } },
               /op 0 \(update\): a is not in subcanvas f2: with "in", ops reach only its members and the refs of this call/,
            ],
            [{ op: "move", ids: ["c", "b"], dx: 1, dy: 0 }, /b is not in subcanvas f2/],
            [{ op: "delete", ids: ["f2"] }, /f2 is not in subcanvas f2/],
            [{ op: "reorder", ids: ["a"], to: "front" }, /a is not in subcanvas f2/],
            [{ op: "group", ids: ["c", "a"] }, /a is not in subcanvas f2/],
            [
               { op: "create", type: "arrow", from: { element: "c" }, to: { element: "a" } },
               /a is not in subcanvas f2/,
            ],
            [{ op: "connect", id: "c", to: { element: "a" } }, /a is not in subcanvas f2/],
            [
               { op: "create", type: "frame", x: 0, y: 0, collapsed: true },
               /subcanvas f2 cannot hold a subcanvas: leave out collapsed/,
            ],
            [
               { op: "create", type: "rect", x: 0, y: 0, frameId: "f1" },
               /with "in", elements stay in subcanvas f2: frameId can only be f2/,
            ],
            [{ op: "create", type: "rect", x: 0, y: 0, frameId: null }, /frameId can only be f2/],
            [{ op: "update", id: "c", set: { frameId: "" } }, /frameId can only be f2/],
         ];
         for (const [op, msg] of bad)
            expect(() => plan2({ in: "f2", ops: [op] }), JSON.stringify(op)).toThrow(msg);
         // A frameId of the subcanvas itself is fine.
         const ok = plan2({
            in: "f2",
            ops: [{ op: "create", type: "rect", x: 0, y: 0, frameId: "f2" }],
         });
         expect(frameOf(applyOps(framed, ok.ops).doc, ok.created[0]!.id)).toBe("f2");
      });

      it("fails for an in that is no subcanvas", () => {
         const ops = [{ op: "move", ids: ["a"], dx: 1, dy: 0 }];
         expect(() => plan2({ in: "f1", ops })).toThrow(
            "canvas_edit: frame f1 is not collapsed, so it is no subcanvas: its members are on the board, leave out `in`. Nothing was changed.",
         );
         expect(() => plan2({ in: "zz", ops })).toThrow(
            "canvas_edit: no element zz: `in` takes the id of a subcanvas (a collapsed frame). Nothing was changed.",
         );
         expect(() => plan2({ in: "b", ops })).toThrow(/element b is a rect, not a subcanvas/);
      });

      it("without in, its members are out of reach", () => {
         const hint =
            /c is in subcanvas f2 \(a collapsed frame\), not on the board: use "in": "f2" and its local coordinates/;
         const ops: object[] = [
            { op: "update", id: "c", set: { x: 1 } },
            { op: "move", ids: ["c"], dx: 1, dy: 0 },
            { op: "delete", ids: ["a", "c"] },
            { op: "reorder", ids: ["c"], to: "back" },
            { op: "group", ids: ["a", "c"] },
            { op: "create", type: "arrow", from: { element: "a" }, to: { element: "c" } },
         ];
         for (const op of ops) expect(() => plan2({ ops: [op] }), JSON.stringify(op)).toThrow(hint);
         // The subcanvas itself is on the board: it moves (with its members) and renames.
         const d = run2({
            ops: [
               { op: "move", ids: ["f2"], dx: 10, dy: 0 },
               { op: "update", id: "f2", set: { name: "Later" } },
            ],
         });
         expect(find(d, "c")).toMatchObject({ x: 1060 });
         expect(find(d, "f2")).toMatchObject({ x: 1010, name: "Later", collapsed: true });
      });

      it("a z-order index counts its members only", () => {
         const two: CanvasDoc = {
            ...framed,
            elements: [...framed.elements, { ...rect("d", 1200), frameId: "f2" }],
         };
         const order = (d: CanvasDoc) => d.elements.map((e) => e.id);
         // d below c: before c on the board, the rest stays.
         const back = run2({ in: "f2", ops: [{ op: "reorder", ids: ["d"], to: 0 }] }, two);
         expect(order(back)).toEqual(["f1", "f2", "a", "b", "d", "c"]);
         expect(local(back).map((e) => e.id)).toEqual(["d", "c"]);
         // Past the last member: on top.
         const top = run2({ in: "f2", ops: [{ op: "reorder", ids: ["d"], to: 1 }] }, back);
         expect(local(top).map((e) => e.id)).toEqual(["c", "d"]);
         // A create at index 1: between c and d.
         const p = plan2(
            { in: "f2", ops: [{ op: "create", type: "rect", x: 0, y: 0, index: 1 }] },
            two,
         );
         const made = applyOps(two, p.ops).doc;
         expect(local(made).map((e) => e.id)).toEqual(["c", p.created[0]!.id, "d"]);
      });

      it("collapsed: false turns it back into a frame as the user's action does; true only sets the flag", () => {
         const p = plan2({ ops: [{ op: "update", id: "f2", set: { collapsed: false } }] });
         const agent = applyOps(framed, p.ops);
         expect(agent.doc).toEqual(applyOps(framed, expandOps(framed, "f2")).doc);
         expect(find(agent.doc, "f2")).not.toHaveProperty("collapsed");
         // Its member now lies SUBCANVAS_PAD inside its corner.
         expect(find(agent.doc, "c")).toMatchObject({ x: 1040, y: -10 });
         expect(applyOps(agent.doc, agent.inverse).doc).toEqual(framed);
         expect(plan2({ ops: [{ op: "update", id: "f1", set: { collapsed: true } }] }).ops).toEqual(
            [{ op: "update", id: "f1", patch: { collapsed: true } }],
         );
      });
   });

   it("deleting a frame keeps its members, in no frame", () => {
      const d = run([{ op: "delete", ids: ["f1"] }], framed);
      expect(find(d, "a")).not.toHaveProperty("frameId");
      expect(d.elements.map((e) => e.id)).toEqual(["f2", "a", "b", "c"]);
   });

   it("deleting a subcanvas first turns it back into a frame: its members land at its card", () => {
      const far: CanvasDoc = {
         ...framed,
         elements: framed.elements.map((e) => (e.id === "c" ? { ...e, x: 5000, y: 3000 } : e)),
      };
      const d = run([{ op: "delete", ids: ["f2"] }], far);
      expect(find(d, "c")).toMatchObject({ x: 1040, y: -10 });
      expect(find(d, "c")).not.toHaveProperty("frameId");
   });

   it("x and y of a subcanvas move its card with its members, so their local places stay", () => {
      const d = run2({ ops: [{ op: "update", id: "f2", set: { x: 1500, name: "Later" } }] });
      expect(find(d, "f2")).toMatchObject({ x: 1500, y: -50, name: "Later", collapsed: true });
      expect(find(d, "c")).toMatchObject({ x: 1550, frameId: "f2" });
   });

   it("collapsed: false with a new box takes nothing that lies under it", () => {
      const d = run2({
         ops: [{ op: "update", id: "f2", set: { collapsed: false, x: 500 } }],
      });
      expect(find(d, "f2")).not.toHaveProperty("collapsed");
      expect(find(d, "b")).not.toHaveProperty("frameId");
   });
});

describe("nested frames through canvas_edit", () => {
   const frame = (id: string, x: number, y: number, w: number, h: number, more = {}) =>
      ({
         id,
         type: "frame",
         x,
         y,
         w,
         h,
         style: {},
         createdAt: 1,
         createdBy: "user",
         name: id,
         ...more,
      }) as CanvasElement;
   const at = (id: string, x: number, y: number, frameId?: string): CanvasElement => ({
      ...rect(id, x),
      y,
      ...(frameId ? { frameId } : {}),
   });
   // o holds i, which holds r1. s (collapsed, at 2000, 0) holds sf, which holds m, and n.
   const nested: CanvasDoc = {
      version: 1,
      elements: [
         frame("o", 0, 0, 1000, 600),
         frame("i", 100, 100, 400, 300, { frameId: "o" }),
         at("r1", 150, 150, "i"),
         frame("loose", 1200, 0, 300, 300),
         frame("s", 2000, 0, 400, 200, { collapsed: true }),
         frame("sf", 2100, 100, 300, 200, { frameId: "s" }),
         at("m", 2150, 150, "sf"),
         at("n", 3000, 0, "s"),
      ],
   };
   const go = (input: { ops: unknown[]; in?: string }, d = nested) => {
      const p = planEdit(d, input, "thread-1", 42);
      return { p, d: applyOps(d, p.ops).doc };
   };
   const parent = (d: CanvasDoc, id: string) => find(d, id).frameId;

   it("sets and unsets frameId on a frame; a new frame can name one", () => {
      const { d } = go({ ops: [{ op: "update", id: "loose", set: { frameId: "o" } }] });
      expect(parent(d, "loose")).toBe("o");
      expect(parent(go({ ops: [{ op: "update", id: "i", set: { frameId: null } }] }).d, "i")).toBe(
         undefined,
      );
      const made = go({
         ops: [{ op: "create", type: "frame", x: 3000, y: 3000, w: 50, h: 50, frameId: "i" }],
      });
      expect(parent(made.d, made.p.created[0]!.id)).toBe("i");
      // By place: a new frame in i joins it (the deepest).
      const placed = go({ ops: [{ op: "create", type: "frame", x: 120, y: 120, w: 50, h: 50 }] });
      expect(parent(placed.d, placed.p.created[0]!.id)).toBe("i");
   });

   it("refuses a frameId that makes a cycle, naming the ids", () => {
      expect(() => go({ ops: [{ op: "update", id: "o", set: { frameId: "i" } }] })).toThrow(
         "op 0 (update): frame o cannot go in frame i: i is o or a frame inside it. Nothing was changed.",
      );
      expect(() => go({ ops: [{ op: "update", id: "i", set: { frameId: "i" } }] })).toThrow(
         /frame i cannot go in frame i/,
      );
      // A frame folded into a subcanvas is out of reach without `in`.
      expect(() => go({ ops: [{ op: "update", id: "loose", set: { frameId: "sf" } }] })).toThrow(
         /frameId sf is in subcanvas s/,
      );
   });

   it("moving the outer frame moves the inner frame and its content", () => {
      const { d } = go({ ops: [{ op: "move", ids: ["o"], dx: 10, dy: 5 }] });
      expect(find(d, "i")).toMatchObject({ x: 110, y: 105, frameId: "o" });
      expect(find(d, "r1")).toMatchObject({ x: 160, y: 155, frameId: "i" });
      // A frame moved onto another joins it.
      const onto = go({ ops: [{ op: "move", ids: ["loose"], dx: -1000, dy: 300 }] }).d;
      expect(parent(onto, "loose")).toBe("o");
   });

   it("with in, reaches inner frames and their members, and places by the deepest frame", () => {
      const { p, d } = go({
         in: "s",
         ops: [
            // Its center (local 175, 175) is in sf (local 100, 100 to 400, 300).
            { op: "create", type: "frame", ref: "x", x: 150, y: 150, w: 50, h: 50 },
            { op: "create", type: "rect", ref: "y", x: 2000, y: 0 },
            // Wholly around n (local 1000, 0): n joins it.
            { op: "create", type: "frame", ref: "z", x: 950, y: -20, w: 300, h: 100 },
            { op: "update", id: "m", set: { label: "M" } },
         ],
      });
      const [x, y, z] = p.created.map((c) => c.id);
      expect(find(d, x!)).toMatchObject({ x: 2150, frameId: "sf" });
      expect(parent(d, y!)).toBe("s");
      expect(parent(d, z!)).toBe("s");
      expect(parent(d, "n")).toBe(z);
      // Moved into sf: n joins it; m moved out of sf: back in the subcanvas.
      const moved = go({
         in: "s",
         ops: [
            { op: "move", ids: ["n"], dx: -850, dy: 150 },
            { op: "move", ids: ["m"], dx: 2000, dy: 0 },
         ],
      }).d;
      expect(parent(moved, "n")).toBe("sf");
      expect(parent(moved, "m")).toBe("s");
      // A frameId in it is fine; one on the board is not.
      expect(
         parent(go({ in: "s", ops: [{ op: "update", id: "n", set: { frameId: "sf" } }] }).d, "n"),
      ).toBe("sf");
      expect(() =>
         go({ in: "s", ops: [{ op: "update", id: "n", set: { frameId: "o" } }] }),
      ).toThrow(/frameId can only be s or a frame in it/);
      // Without in: out of reach.
      expect(() => go({ ops: [{ op: "update", id: "sf", set: { name: "x" } }] })).toThrow(
         /sf is in subcanvas s/,
      );
      expect(() => go({ in: "sf", ops: [{ op: "delete", ids: ["m"] }] })).toThrow(
         /frame sf is a frame inside subcanvas s, not a subcanvas: use "in": "s"/,
      );
   });

   it("deleting a frame with in puts its members in its parent", () => {
      const { d } = go({ in: "s", ops: [{ op: "delete", ids: ["sf"] }] });
      expect(parent(d, "m")).toBe("s");
   });

   it("refuses a collapse in a subcanvas or of a frame that holds one", () => {
      expect(() =>
         go({ in: "s", ops: [{ op: "update", id: "sf", set: { collapsed: true } }] }),
      ).toThrow(/frame sf is inside subcanvas s: a subcanvas cannot hold a subcanvas/);
      const held: CanvasDoc = {
         ...nested,
         elements: nested.elements.map((e) => (e.id === "s" ? { ...e, frameId: "loose" } : e)),
      };
      expect(() =>
         go({ ops: [{ op: "update", id: "loose", set: { collapsed: true } }] }, held),
      ).toThrow(/frame loose holds subcanvas s: a subcanvas cannot hold a subcanvas/);
      // An inner frame on the board can collapse (a card inside a frame).
      expect(
         find(go({ ops: [{ op: "update", id: "i", set: { collapsed: true } }] }).d, "i"),
      ).toMatchObject({ collapsed: true });
   });
});

describe("canvas_edit align and distribute", () => {
   it("align moves elements like the style panel", () => {
      const d: CanvasDoc = { version: 1, elements: [rect("a"), { ...rect("b", 300), y: 80 }] };
      const out = run([{ op: "align", ids: ["a", "b"], to: "top" }], d);
      expect([find(out, "a").y, find(out, "b").y]).toEqual([0, 0]);
      expect(editSchema.validate({ ops: [{ op: "align", ids: ["a"], to: "up" }] }).valid).toBe(
         false,
      );
   });

   it("distribute spaces 3 or more; fewer fails with a message", () => {
      const d: CanvasDoc = { version: 1, elements: [rect("a"), rect("b", 120), rect("c", 600)] };
      const out = run([{ op: "distribute", ids: ["a", "b", "c"], axis: "x" }], d);
      expect(find(out, "b").x).toBe(300);
      expect(() => plan([{ op: "distribute", ids: ["a", "b"], axis: "x" }], d)).toThrow(EditError);
      expect(() => plan([{ op: "align", ids: ["a"], to: "left" }], d)).toThrow(/2 or more/);
   });
});

describe("canvas_edit runs", () => {
   const bold = { text: "v2", bold: true };
   const runs = [{ text: "Cart " }, bold];

   it("create with only runs sets the text from them, normalized", () => {
      const p = plan([
         {
            op: "create",
            type: "rect",
            ref: "r",
            x: 0,
            y: 0,
            runs: [{ text: "Cart " }, bold],
         },
         { op: "create", type: "text", ref: "t", x: 0, y: 100, runs: [{ text: "plain" }] },
         {
            op: "create",
            type: "arrow",
            ref: "ar",
            from: { x: 0, y: 0 },
            to: { x: 50, y: 50 },
            runs,
         },
      ]);
      const d = applyOps(doc, p.ops).doc;
      expect(find(d, p.created[0]!.id)).toMatchObject({
         label: "Cart v2",
         runs: [{ text: "Cart " }, bold],
      });
      // No mark: plain text stays plain.
      const t = find(d, p.created[1]!.id);
      expect(t).toMatchObject({ text: "plain" });
      expect(t).not.toHaveProperty("runs");
      expect(find(d, p.created[2]!.id)).toMatchObject({ label: "Cart v2" });
   });

   it("create with a text that differs from the runs fails; an equal one passes", () => {
      expect(() =>
         plan([{ op: "create", type: "rect", x: 0, y: 0, label: "Cart v3", runs }]),
      ).toThrow(/runs texts joined must equal label/);
      const d = run([{ op: "create", type: "rect", ref: "r", x: 0, y: 0, label: "Cart v2", runs }]);
      expect(d.elements.at(-1)).toMatchObject({ label: "Cart v2", runs });
   });

   it("a taller run makes a taller text", () => {
      const h = (runs: unknown[]) =>
         run([{ op: "create", type: "text", x: 0, y: 0, runs }]).elements.at(-1)!.h;
      expect(h([{ text: "a" }, { text: "b", size: "xl" }])).toBeGreaterThan(
         h([{ text: "a" }, { text: "b", bold: true }]),
      );
   });

   it("runs are for text, rect, ellipse, arrow, brace and icon", () => {
      expect(() => plan([{ op: "create", type: "frame", x: 0, y: 0, runs }])).toThrow(
         /runs cannot be set on a frame/,
      );
   });

   it("rejects bad runs by the schema", () => {
      expect(() =>
         plan([{ op: "create", type: "rect", x: 0, y: 0, runs: [{ text: "" }] }]),
      ).toThrow(/Nothing was changed/);
      expect(() => plan([{ op: "create", type: "rect", x: 0, y: 0, runs: [] }])).toThrow(
         /Nothing was changed/,
      );
      expect(() =>
         plan([{ op: "create", type: "rect", x: 0, y: 0, runs: [{ text: "a", size: "huge" }] }]),
      ).toThrow(/Nothing was changed/);
   });

   it("update with runs sets the text; unmarked runs remove them", () => {
      const d1 = run([{ op: "update", id: "a", set: { runs } }]);
      expect(find(d1, "a")).toMatchObject({ label: "Cart v2", runs });
      const d2 = run(
         [{ op: "update", id: "a", set: { runs: [{ text: "x" }, { text: "y" }] } }],
         d1,
      );
      expect(find(d2, "a")).toMatchObject({ label: "xy" });
      expect(find(d2, "a")).not.toHaveProperty("runs");
      expect(() => plan([{ op: "update", id: "a", set: { label: "no", runs } }], d1)).toThrow(
         /must equal label/,
      );
      expect(
         find(run([{ op: "update", id: "a", set: { label: "Cart v2", runs } }]), "a"),
      ).toMatchObject({ runs });
   });

   it("update of only the text drops the runs", () => {
      const d1 = run([{ op: "update", id: "a", set: { runs } }]);
      const d2 = run([{ op: "update", id: "a", set: { label: "Rewritten" } }], d1);
      expect(find(d2, "a")).toMatchObject({ label: "Rewritten" });
      expect(find(d2, "a")).not.toHaveProperty("runs");
      // Undo brings them back.
      const p = plan([{ op: "update", id: "a", set: { label: "Rewritten" } }], d1);
      const back = applyOps(d1, p.ops);
      expect(find(applyOps(back.doc, back.inverse).doc, "a")).toMatchObject({ runs });
   });

   it("update of a text element with runs resets its height and unsets measured", () => {
      const d0 = run([{ op: "create", type: "text", x: 0, y: 0, text: "ab" }]);
      const id = d0.elements.at(-1)!.id;
      const h0 = find(d0, id).h as number;
      const d1 = run(
         [{ op: "update", id, set: { runs: [{ text: "a" }, { text: "b", size: "xl" }] } }],
         d0,
      );
      expect(find(d1, id).h as number).toBeGreaterThan(h0);
   });
});

describe("canvas_edit comments", () => {
   const comment: CanvasElement = {
      id: "c",
      type: "comment",
      x: 100,
      y: -24,
      w: 24,
      h: 24,
      style: {},
      createdAt: 1,
      createdBy: "user",
      anchor: { element: "a" },
      messages: [{ id: "m1", text: "Too small", at: 1 }],
      resolved: false,
   };
   const cdoc: CanvasDoc = { ...doc, elements: [...doc.elements, comment] };

   it("cannot create a comment: it is not a type canvas_edit makes", () => {
      expect(() =>
         plan([{ op: "create", type: "comment", x: 0, y: 0, messages: [] }], cdoc),
      ).toThrow(EditError);
   });

   it.each([
      ["update", { op: "update", id: "c", set: { x: 5 } }],
      ["move", { op: "move", ids: ["c"], dx: 5, dy: 5 }],
      ["delete", { op: "delete", ids: ["c"] }],
      ["reorder", { op: "reorder", ids: ["c"], to: "front" }],
      ["group", { op: "group", ids: ["a", "c"] }],
      ["align", { op: "align", ids: ["a", "c"], to: "left" }],
   ])("refuses %s of a comment: it is the user's", (_, op) => {
      expect(() => plan([op], cdoc)).toThrow(EditError);
      expect(() => plan([op], cdoc)).toThrow("a comment is the user's");
   });

   it("deleting the element a comment is on detaches the comment (kept, at its spot)", () => {
      const d = run([{ op: "delete", ids: ["a"] }], cdoc);
      expect(find(d, "c")).toMatchObject({ anchor: { element: "a" }, x: 100, y: -24 });
   });
});

describe("rect and ellipse label place and icon through canvas_edit", () => {
   const icons = new Set(["database", "server"]);
   const planWith = (ops: unknown[], d = doc) => planEdit(d, { ops }, "thread-1", 42, icons);
   const runWith = (ops: unknown[], d = doc) => applyOps(d, planWith(ops, d).ops).doc;
   const made = (d: CanvasDoc) => d.elements.at(-1) as Record<string, unknown>;

   it("creates a shape with its label place and icon", () => {
      const el = made(
         runWith([
            {
               op: "create",
               type: "ellipse",
               x: 0,
               y: 0,
               label: "DB",
               align: "start",
               valign: "top",
               icon: "database",
               iconAt: "top-right",
               iconPlace: "edge",
               iconShape: "circle",
               iconFill: "solid",
            },
         ]),
      );
      expect(el).toMatchObject({
         type: "ellipse",
         align: "start",
         valign: "top",
         icon: "database",
         iconAt: "top-right",
         iconPlace: "edge",
         iconShape: "circle",
         iconFill: "solid",
      });
      // No icon asked for: no icon field.
      expect(
         made(runWith([{ op: "create", type: "rect", x: 0, y: 0, icon: null }])),
      ).not.toHaveProperty("icon");
   });

   it("checks the icon name and the values", () => {
      expect(() => planWith([{ op: "create", type: "rect", x: 0, y: 0, icon: "databse" }])).toThrow(
         /unknown icon "databse"/,
      );
      expect(() => planWith([{ op: "update", id: "a", set: { icon: "databse" } }])).toThrow(
         /unknown icon/,
      );
      expect(() => planWith([{ op: "update", id: "a", set: { iconAt: "corner" } }])).toThrow();
      expect(() => planWith([{ op: "update", id: "a", set: { shape: "circle" } }])).toThrow(
         /shape cannot be set on a rect/,
      );
   });

   it("updates the icon, and null or none removes it with its place and look", () => {
      const withIcon = runWith([
         { op: "update", id: "a", set: { icon: "server", iconAt: "left", iconShape: "square" } },
      ]);
      expect(find(withIcon, "a")).toMatchObject({
         icon: "server",
         iconAt: "left",
         iconShape: "square",
      });
      for (const none of [null, "none"]) {
         const gone = find(
            runWith([{ op: "update", id: "a", set: { icon: none } }], withIcon),
            "a",
         );
         for (const k of ["icon", "iconAt", "iconShape"]) expect(gone).not.toHaveProperty(k);
         expect(gone.label).toBe("a");
      }
   });

   it("gives an icon element a shape, filled by its style", () => {
      const d = runWith([
         { op: "create", type: "icon", ref: "ic", x: 0, y: 0, name: "server" },
         { op: "update", id: "ic", set: { shape: "circle", style: { fill: "semi" } } },
      ]);
      expect(made(d)).toMatchObject({ shape: "circle", style: { fill: "semi" } });
   });
});
