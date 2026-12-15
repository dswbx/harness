import { describe, expect, it } from "vitest";
import {
   commentLabel,
   deleteMessageOps,
   editMessageOps,
   isDetached,
   makeComment,
   moveCommentOps,
   replyOps,
   resolveOps,
} from "./comment";
import { collapseOps, expandOps } from "./frames";
import { applyOps } from "./ops";
import { parseValue } from "./parse";
import { PIN_SIZE, pinBox, pinSpace, pinSpot } from "./pin";
import type { CanvasDoc, CanvasElement, CommentElement } from "./schema";

const base = { style: {}, createdAt: 1, createdBy: "user" };
const r1: CanvasElement = {
   ...base,
   id: "r1",
   type: "rect",
   x: 100,
   y: 100,
   w: 200,
   h: 80,
   label: "Bike trip",
};
const doc: CanvasDoc = { version: 1, elements: [r1] };

const find = (d: CanvasDoc, id: string): CommentElement => {
   const el = d.elements.find((e) => e.id === id);
   if (el?.type !== "comment") throw new Error(`no comment ${id}`);
   return el;
};
/** `doc` with comment `c` added, and the comment as it is in it. */
const withComment = (d: CanvasDoc, c: CommentElement | null) => {
   if (!c) throw new Error("no comment");
   return applyOps(d, [{ op: "create", element: c }]).doc;
};

describe("comments", () => {
   it("a new comment is a valid element at its anchor's spot, with one open message", () => {
      const c = makeComment(doc, { element: "r1" }, "  Which tent?  ", undefined, null, 5)!;
      expect(parseValue({ version: 1, elements: [r1, c] }).ok).toBe(true);
      expect(c.messages).toEqual([{ id: c.messages[0]!.id, text: "Which tent?", at: 5 }]);
      expect(c.resolved).toBe(false);
      expect(pinSpot(doc, c)).toEqual({ x: 300, y: 100 });
      expect({ x: c.x, y: c.y, w: c.w }).toEqual({ x: 300, y: 100 - PIN_SIZE, w: PIN_SIZE });
      const area = makeComment(doc, { area: { x: 0, y: 0, w: 50, h: 40 } }, "a")!;
      expect(pinSpot(doc, area)).toEqual({ x: 50, y: 0 });
      expect(makeComment(doc, { x: 1, y: 2 }, "   ")).toBeNull();
      expect(commentLabel(doc, c)).toBe("on Bike trip");
      expect(commentLabel(doc, area)).toBe("on an area");
   });

   it("reply, edit, resolve and delete a message are one update each, undone by its inverse", () => {
      const c0 = makeComment(doc, { x: 5, y: 5 }, "First", undefined, null, 1)!;
      const d0 = withComment(doc, c0);
      const steps: [string, (c: CommentElement) => ReturnType<typeof replyOps>][] = [
         ["reply", (c) => replyOps(c, "Second", 2)],
         ["edit", (c) => editMessageOps(c, c.messages[0]!.id, "First!", 3)],
         ["resolve", (c) => resolveOps(c, true)],
         ["delete", (c) => deleteMessageOps(c, c.messages[1]!.id)],
      ];
      let cur = d0;
      for (const [name, opsOf] of steps) {
         const ops = opsOf(find(cur, c0.id));
         expect(ops, name).toHaveLength(1);
         const r = applyOps(cur, ops);
         expect(parseValue(r.doc).ok, name).toBe(true);
         expect(applyOps(r.doc, r.inverse).doc, name).toEqual(cur);
         cur = r.doc;
      }
      const c = find(cur, c0.id);
      expect(c.resolved).toBe(true);
      expect(c.messages).toEqual([{ id: c0.messages[0]!.id, text: "First!", at: 1, edited: 3 }]);
   });

   it("no op for an empty text, the same text, an unknown message or no change of state", () => {
      const c = makeComment(doc, { x: 5, y: 5 }, "First")!;
      const id = c.messages[0]!.id;
      expect(replyOps(c, "  ")).toEqual([]);
      expect(editMessageOps(c, id, "First")).toEqual([]);
      expect(editMessageOps(c, id, " ")).toEqual([]);
      expect(editMessageOps(c, "nope", "x")).toEqual([]);
      expect(deleteMessageOps(c, "nope")).toEqual([]);
      expect(resolveOps(c, false)).toEqual([]);
   });

   it("deleting the last message deletes the comment (undo brings it back)", () => {
      const c = makeComment(doc, { x: 5, y: 5 }, "Only")!;
      const d0 = withComment(doc, c);
      const ops = deleteMessageOps(find(d0, c.id), c.messages[0]!.id);
      expect(ops).toEqual([{ op: "delete", ids: [c.id] }]);
      const r = applyOps(d0, ops);
      expect(r.doc).toEqual(doc);
      expect(applyOps(r.doc, r.inverse).doc).toEqual(d0);
   });

   it("deleting its element keeps the anchor (detached) at the last spot; undo links it again", () => {
      const c = makeComment(doc, { element: "r1" }, "Hi")!;
      const d0 = applyOps(withComment(doc, c), [{ op: "move", ids: ["r1"], dx: 50, dy: 10 }]).doc;
      // The comment follows its element.
      expect(pinBox(d0, find(d0, c.id))).toEqual({ x: 350, y: 86, w: 24, h: 24 });
      expect(isDetached(d0, find(d0, c.id))).toBe(false);
      const del = applyOps(d0, [{ op: "delete", ids: ["r1"] }]);
      const loose = find(del.doc, c.id);
      expect(loose.anchor).toEqual({ element: "r1" });
      expect(isDetached(del.doc, loose)).toBe(true);
      expect(pinSpot(del.doc, loose)).toEqual({ x: 350, y: 110 });
      expect(commentLabel(del.doc, loose)).toBe("on a deleted element");
      const back = applyOps(del.doc, del.inverse).doc;
      expect(back).toEqual(d0);
      expect(isDetached(back, find(back, c.id))).toBe(false);
   });
});

describe("dragging a comment", () => {
   it("moves a point or an area comment, anchor and marker; undo puts it back", () => {
      const pt = makeComment(doc, { x: 5, y: 5 }, "p")!;
      const area = makeComment(doc, { area: { x: 0, y: 0, w: 50, h: 40 } }, "a")!;
      const d0 = withComment(withComment(doc, pt), area);
      const moved = applyOps(d0, [...moveCommentOps(pt, 10, -5), ...moveCommentOps(area, 7, 3)]);
      expect(find(moved.doc, pt.id)).toMatchObject({ anchor: { x: 15, y: 0 }, x: pt.x + 10 });
      expect(find(moved.doc, area.id).anchor).toEqual({ area: { x: 7, y: 3, w: 50, h: 40 } });
      expect(pinSpot(moved.doc, find(moved.doc, area.id))).toEqual({ x: 57, y: 3 });
      expect(parseValue(moved.doc).ok).toBe(true);
      expect(applyOps(moved.doc, moved.inverse).doc).toEqual(d0);
   });

   it("does not move a comment on an element, or by nothing", () => {
      const c = makeComment(doc, { element: "r1" }, "e")!;
      expect(moveCommentOps(c, 10, 10)).toEqual([]);
      expect(moveCommentOps(makeComment(doc, { x: 1, y: 1 }, "p")!, 0, 0)).toEqual([]);
   });
});

describe("comments in a subcanvas", () => {
   const frame: CanvasElement = {
      ...base,
      id: "f",
      type: "frame",
      x: 0,
      y: 0,
      w: 600,
      h: 400,
      name: "F",
      collapsed: true,
   };
   const m: CanvasElement = {
      ...base,
      id: "m",
      type: "rect",
      x: 50,
      y: 50,
      w: 100,
      h: 40,
      label: "M",
      frameId: "f",
   };
   const sdoc: CanvasDoc = { version: 1, elements: [frame, m, r1] };

   it("a comment on a member detached by delete stays in the subcanvas, at its spot there", () => {
      const c = makeComment(sdoc, { element: "m" }, "Hi", undefined, "f")!;
      expect(c.frameId).toBeUndefined();
      const d0 = withComment(sdoc, c);
      const del = applyOps(d0, [{ op: "delete", ids: ["m"] }]);
      const loose = find(del.doc, c.id);
      expect(loose.frameId).toBe("f");
      expect(pinSpace(del.doc, loose)).toBe("f");
      expect(pinSpot(del.doc, loose, undefined, "f")).toEqual({ x: 150, y: 50 });
      // Closed: on the card's top right.
      expect(pinSpot(del.doc, loose)).toEqual(pinSpot(d0, find(d0, c.id)));
      expect(applyOps(del.doc, del.inverse).doc).toEqual(d0);
   });

   it("deleted with its subcanvas, the element's comment names no frame that is gone", () => {
      const c = makeComment(sdoc, { element: "m" }, "Hi", undefined, "f")!;
      const d0 = withComment(sdoc, c);
      const del = applyOps(d0, [{ op: "delete", ids: ["f", "m"] }]);
      const loose = find(del.doc, c.id);
      expect(loose.frameId).toBeUndefined();
      expect(pinSpace(del.doc, loose)).toBeNull();
      expect(parseValue(del.doc).ok).toBe(true);
      expect(applyOps(del.doc, del.inverse).doc).toEqual(d0);
   });

   it("moves with its subcanvas: on a point and detached", () => {
      const onPoint = makeComment(sdoc, { x: 300, y: 200 }, "a", undefined, "f")!;
      const onMember = makeComment(sdoc, { element: "m" }, "b", undefined, "f")!;
      let d = withComment(withComment(sdoc, onPoint), onMember);
      d = applyOps(d, [{ op: "delete", ids: ["m"] }]).doc;
      d = applyOps(d, [{ op: "move", ids: ["f"], dx: 10, dy: 20 }]).doc;
      expect(pinSpot(d, find(d, onPoint.id), undefined, "f")).toEqual({ x: 310, y: 220 });
      expect(pinSpot(d, find(d, onMember.id), undefined, "f")).toEqual({ x: 160, y: 70 });
   });

   it("joins a frame turned into a subcanvas, and leaves it when it turns back", () => {
      const plain = {
         ...sdoc,
         elements: sdoc.elements.map((e) =>
            e.id === "f" ? { ...frame, collapsed: undefined } : e,
         ),
      } as CanvasDoc;
      const inside = makeComment(plain, { x: 300, y: 200 }, "a")!;
      const outside = makeComment(plain, { x: 900, y: 900 }, "b")!;
      const onMember = makeComment(plain, { element: "m" }, "c")!;
      const d0 = withComment(withComment(withComment(plain, inside), outside), onMember);
      const ops = collapseOps(d0, "f");
      expect(ops).toContainEqual({ op: "update", id: inside.id, patch: { frameId: "f" } });
      expect(ops.some((o) => o.op === "update" && o.id === outside.id)).toBe(false);
      expect(ops.some((o) => o.op === "update" && o.id === onMember.id)).toBe(false);
      const d1 = applyOps(d0, ops).doc;
      expect(pinSpace(d1, find(d1, inside.id))).toBe("f");
      expect(pinSpace(d1, find(d1, onMember.id))).toBe("f");
      const d2 = applyOps(d1, expandOps(d1, "f")).doc;
      expect(find(d2, inside.id).frameId).toBeUndefined();
   });
});
