import type { EdgeChangeset, NodeChange, NodeChangeset } from "@xyflow/react";
import { endAnchor, lockAxis, snapAngle } from "../doc/geometry";
import type { Op } from "../doc/ops";
import { type CanvasDoc, type CanvasElement, isArrow } from "../doc/schema";
import { type Board, newGestureKey, round } from "./board";
import { isDepLine } from "./deps";
import { type FlowEdge, type FlowNode, ownerOf, pointEnd } from "./flow";
import { snapPoint, snapSpan, snapV } from "./snap";

// React Flow -> document

/** Where each node was when its drag began, per drag gesture (Shift locks to the dominant axis). */
const dragStarts = new WeakMap<
   Board,
   { key: string | null; at: Map<string, { x: number; y: number }> }
>();

/** The doc position React Flow's node `id` stands for: an element's corner or a loose arrow end. */
function nodeAt(doc: CanvasDoc, id: string) {
   const owner = doc.elements.find((e) => e.id === ownerOf(id));
   if (!owner) return null;
   const end = pointEnd(id);
   if (end && isArrow(owner)) {
      const e = owner[end];
      return "element" in e ? null : { x: e.x, y: e.y };
   }
   return { x: owner.x, y: owner.y };
}

/**
 * Node changes from React Flow (moves, resizes, measured sizes, selection) applied to the board.
 * `snap`: the grid size moved and resized elements land on (null: free).
 */
export function applyNodeChanges(
   board: Board,
   changes: NodeChangeset<FlowNode>,
   snap: number | null = null,
) {
   const cur = board.doc();
   const byId = new Map(cur.elements.map((e) => [e.id, e]));
   const positions = new Map<string, { x: number; y: number }>();
   const resized = new Map<string, { w: number; h: number }>();
   const on = new Set<string>();
   const off = new Set<string>();
   let measuredChanged = false;
   for (const ch of changes) {
      if (ch.type === "position" && ch.position) positions.set(ch.id, ch.position);
      else if (ch.type === "dimensions" && ch.dimensions) {
         const { width: w, height: h } = ch.dimensions;
         if (!pointEnd(ch.id) && board.measured(ch.id, w, h)) measuredChanged = true;
         if (ch.resizing || ch.setAttributes) resized.set(ch.id, { w, h });
      } else if (ch.type === "select") (ch.selected ? on : off).add(ownerOf(ch.id));
   }
   // Shift while dragging: moved loose ends snap to 15° around the other end (alone), else the
   // move locks to its dominant axis, measured from where the drag began.
   constrainDrag(board, cur, [...changes], positions, resized);
   if (snap) snapChanges(board, byId, [...changes], positions, resized, snap);
   const ops: Op[] = [];
   // Resizes: position (left or top handle) and size in one update.
   for (const [id, size] of resized) {
      const el = byId.get(id);
      if (!el || isArrow(el)) continue;
      const p = positions.get(id);
      const patch: Record<string, unknown> =
         el.type === "text"
            ? { w: Math.round(size.w) }
            : { w: Math.round(size.w), h: Math.round(size.h) };
      if (p) Object.assign(patch, { x: round(p.x), y: round(p.y) });
      if (el.measured && el.type !== "text")
         patch.measured = { w: Math.round(size.w), h: Math.round(size.h) };
      ops.push({ op: "update", id, patch });
   }
   // Moves: one op per shared delta; a moved loose arrow end moves its arrow.
   const delta = new Map<string, { dx: number; dy: number }>();
   const dragged = new Set(
      [...changes].flatMap((c) => (c.type === "position" && c.dragging ? [c.id] : [])),
   );
   for (const [nodeId, p] of positions) {
      if (resized.has(nodeId)) continue;
      const end = pointEnd(nodeId);
      const owner = byId.get(ownerOf(nodeId));
      if (!owner) continue;
      let from: { x: number; y: number };
      if (end && isArrow(owner)) {
         const e = owner[end];
         if ("element" in e) continue;
         from = e;
      } else from = owner;
      const dx = round(p.x) - from.x;
      const dy = round(p.y) - from.y;
      if (!dx && !dy) continue;
      delta.set(owner.id, { dx, dy });
   }
   // React Flow drags only the pressed node when it was not selected yet (it fixes the drag items
   // before the selection grows to its Group): its Group, as a click would select it, moves too,
   // by the same delta, unless React Flow moves that member itself.
   for (const [id, d] of [...delta]) {
      if (!dragged.has(id) || pointEnd(id)) continue;
      for (const member of board.expand([id])) if (!delta.has(member)) delta.set(member, d);
   }
   const moves = new Map<string, { dx: number; dy: number; ids: Set<string> }>();
   for (const [id, { dx, dy }] of delta) {
      const k = `${dx},${dy}`;
      const m = moves.get(k) ?? { dx, dy, ids: new Set<string>() };
      m.ids.add(id);
      moves.set(k, m);
   }
   for (const m of moves.values()) ops.push({ op: "move", ids: [...m.ids], dx: m.dx, dy: m.dy });
   if (ops.length) board.apply(ops, { undoKey: board.ui.get().gesture ?? newGestureKey("move") });
   if (on.size || off.size) changeSelection(board, on, off);
   if (measuredChanged) board.ui.set({ measureTick: board.ui.get().measureTick + 1 });
}

/** Edge changes from React Flow applied to the board: only selection. */
export function applyEdgeChanges(board: Board, changes: EdgeChangeset<FlowEdge>) {
   const on = new Set<string>();
   const off = new Set<string>();
   for (const ch of changes)
      if (ch.type === "select" && !isDepLine(ch.id)) (ch.selected ? on : off).add(ch.id);
   if (!on.size && !off.size) return;
   changeSelection(board, on, off);
}

/**
 * React Flow's selection changes applied: whole Groups go on or off together (a member being
 * deselected, e.g. by Shift-click, deselects its Group), and an element that goes on wins.
 */
function changeSelection(board: Board, on: Set<string>, off: Set<string>) {
   const onAll = new Set(board.expand([...on]));
   const offAll = new Set(board.expand([...off]));
   const cur = board.ui.get().selection;
   board.select([...new Set([...cur.filter((id) => !offAll.has(id) || onAll.has(id)), ...onAll])]);
}

/** Records drag starts and, with Shift held, rewrites `positions` in place. */
function constrainDrag(
   board: Board,
   doc: CanvasDoc,
   changes: NodeChange<FlowNode>[],
   positions: Map<string, { x: number; y: number }>,
   resized: Map<string, { w: number; h: number }>,
) {
   const gesture = board.ui.get().gesture;
   let rec = dragStarts.get(board);
   if (!rec || rec.key !== gesture) {
      rec = { key: gesture, at: new Map() };
      dragStarts.set(board, rec);
   }
   const dragging = new Set(
      changes.flatMap((c) => (c.type === "position" && c.dragging ? [c.id] : [])),
   );
   for (const id of dragging) {
      if (rec.at.has(id)) continue;
      const at = nodeAt(doc, id);
      if (at) rec.at.set(id, at);
   }
   if (!board.ui.get().shift) return;
   const moved = [...positions.keys()].filter((id) => dragging.has(id) && !resized.has(id));
   const only = moved.length === 1 ? moved[0]! : null;
   const end = only ? pointEnd(only) : null;
   const arrow = only && end ? doc.elements.find((e) => e.id === ownerOf(only)) : null;
   for (const id of moved) {
      const p = positions.get(id)!;
      if (arrow && isArrow(arrow) && end && id === only) {
         const anchor = endAnchor(doc, arrow[end === "from" ? "to" : "from"], board.sizes);
         positions.set(id, snapAngle(anchor, p));
         continue;
      }
      const start = rec.at.get(id);
      if (start) positions.set(id, lockAxis(start, p));
   }
}

/**
 * Puts the moves and resizes on the grid, in place. A move shifts every dragged node by one offset
 * (that of the first), so a selection keeps its layout; a resize puts its edges on the grid. Loose
 * arrow ends snap alone, unless Shift holds them to an angle.
 */
function snapChanges(
   board: Board,
   byId: Map<string, CanvasElement>,
   changes: NodeChange<FlowNode>[],
   positions: Map<string, { x: number; y: number }>,
   resized: Map<string, { w: number; h: number }>,
   g: number,
) {
   for (const [id, size] of resized) {
      const el = byId.get(id);
      if (!el || isArrow(el)) continue;
      const p = positions.get(id);
      const x = snapEdge(p?.x ?? el.x, el.x, size.w, g);
      // A text's height follows its content.
      const y = el.type === "text" ? null : snapEdge(p?.y ?? el.y, el.y, size.h, g);
      if (p) positions.set(id, { x: x.x, y: y ? y.x : p.y });
      resized.set(id, { w: x.w, h: y ? y.w : size.h });
   }
   const dragging = new Set(
      changes.flatMap((c) => (c.type === "position" && c.dragging ? [c.id] : [])),
   );
   let offset: { x: number; y: number } | null = null;
   for (const [id, p] of positions) {
      if (resized.has(id) || !dragging.has(id)) continue;
      if (pointEnd(id)) {
         if (!board.ui.get().shift) positions.set(id, snapPoint(p, g));
         continue;
      }
      offset ??= { x: snapV(p.x, g) - p.x, y: snapV(p.y, g) - p.y };
      positions.set(id, { x: p.x + offset.x, y: p.y + offset.y });
   }
}

/** A resized span from `start` (`from`: where it began): its moving edges on the grid. */
function snapEdge(start: number, from: number, len: number, g: number) {
   if (start !== from) return snapSpan(start, len, g);
   return { x: from, w: Math.max(g, snapV(from + len, g) - from) };
}
