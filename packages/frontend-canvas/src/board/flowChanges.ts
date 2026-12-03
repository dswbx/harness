import type { EdgeChangeset, NodeChangeset } from "@xyflow/react";
import type { Op } from "../doc/ops";
import { isArrow } from "../doc/schema";
import { type Board, newGestureKey, round } from "./board";
import { type FlowEdge, type FlowNode, ownerOf, pointEnd } from "./flow";

// React Flow -> document

/** Node changes from React Flow (moves, resizes, measured sizes, selection) applied to the board. */
export function applyNodeChanges(board: Board, changes: NodeChangeset<FlowNode>) {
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
   const moves = new Map<string, { dx: number; dy: number; ids: Set<string> }>();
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
      const k = `${dx},${dy}`;
      const m = moves.get(k) ?? { dx, dy, ids: new Set<string>() };
      m.ids.add(owner.id);
      moves.set(k, m);
   }
   for (const m of moves.values()) ops.push({ op: "move", ids: [...m.ids], dx: m.dx, dy: m.dy });
   if (ops.length) board.apply(ops, { undoKey: board.ui.get().gesture ?? newGestureKey("move") });
   if (on.size || off.size) {
      const cur = board.ui.get().selection;
      board.select([...new Set([...cur.filter((id) => !off.has(id) || on.has(id)), ...on])]);
   }
   if (measuredChanged) board.ui.set({ measureTick: board.ui.get().measureTick + 1 });
}

/** Edge changes from React Flow applied to the board: only selection. */
export function applyEdgeChanges(board: Board, changes: EdgeChangeset<FlowEdge>) {
   const on = new Set<string>();
   const off = new Set<string>();
   for (const ch of changes) if (ch.type === "select") (ch.selected ? on : off).add(ch.id);
   if (!on.size && !off.size) return;
   const cur = board.ui.get().selection;
   board.select([...new Set([...cur.filter((id) => !off.has(id) || on.has(id)), ...on])]);
}
