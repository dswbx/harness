import type { TaskDepKind } from "@harness/api";
import type { Edge, Node } from "@xyflow/react";
import { clampTaskSize } from "../doc/make";
import { type ArrowEnd, type CanvasDoc, type CanvasElement, isArrow, isBound } from "../doc/schema";
import type { DepLine } from "./deps";

// Document -> React Flow nodes and edges. React Flow only draws: the document is the truth. A loose
// arrow end becomes a tiny hidden "point" node, because a React Flow edge needs a node at each end;
// it is selectable and draggable, so marquee and multi-move carry loose ends along. Pins are not
// nodes: the side chat layer draws them. Dependency Lines (`deps.ts`) are edges of type `dep`
// between task cards, under all elements; they are not in the document, and a click selects one in
// the board's ui state (`depLine`), not as an element.

export type ElementData = { el: CanvasElement };
export type FlowNode = Node<ElementData>;
/** `kind`: a Dependency Line's kind (arrows have no data). */
export type FlowEdge = Edge<{ kind?: TaskDepKind }>;

/** Node types per element type; a type this version does not know gets a placeholder. */
const NODE_TYPE: Partial<Record<CanvasElement["type"], string>> = {
   rect: "rect",
   ellipse: "ellipse",
   text: "text",
   image: "image",
   file: "file",
   note: "note",
   html: "html",
   terminal: "terminal",
   link: "link",
   brace: "brace",
   icon: "icon",
   task: "task",
};

// KEEP_HANDLES: a node object without `measured` makes React Flow drop its handle bounds until it
// measures the node again, and every edge at it renders nothing for a frame: the edge's DOM is made
// anew, so a double-click on it is lost and its label editor restarts on each key. Nodes of a known
// size say so, so React Flow keeps the bounds it has.

const POINT_SEP = "::";
export const pointId = (arrowId: string, end: "from" | "to") => `${arrowId}${POINT_SEP}${end}`;
/** The element a node or edge id belongs to (a point node belongs to its arrow). */
export const ownerOf = (id: string) => id.split(POINT_SEP)[0]!;
/** Which end of its arrow a point node is, or null for an element's node. */
export const pointEnd = (id: string): "from" | "to" | null => {
   const end = id.split(POINT_SEP)[1];
   return end === "from" || end === "to" ? end : null;
};

const endNode = (arrowId: string, which: "from" | "to", e: ArrowEnd) =>
   isBound(e) ? e.element : pointId(arrowId, which);

/**
 * A mapper keeps the node objects it made and gives the same object back while nothing about the
 * node changed, so React Flow skips work for it. One mapper per board.
 */
export function createFlowMapper() {
   const cache = new Map<string, { key: unknown[]; node: FlowNode }>();

   function cached(id: string, key: unknown[], make: () => FlowNode): FlowNode {
      const hit = cache.get(id);
      if (hit && hit.key.length === key.length && hit.key.every((k, i) => k === key[i]))
         return hit.node;
      const node = make();
      cache.set(id, { key, node });
      return node;
   }

   return function toFlow(
      doc: CanvasDoc,
      selection: readonly string[],
      editingId: string | null,
      depLines: readonly DepLine[] = [],
   ): { nodes: FlowNode[]; edges: FlowEdge[] } {
      const sel = new Set(selection);
      const ids = new Set(doc.elements.map((e) => e.id));
      const nodes: FlowNode[] = [];
      const edges: FlowEdge[] = depLines.map((l) => ({
         id: l.id,
         type: "dep",
         source: l.from,
         target: l.to,
         selectable: false,
         focusable: false,
         deletable: false,
         zIndex: -1,
         data: { kind: l.kind },
      }));
      const seen = new Set<string>();
      doc.elements.forEach((el, z) => {
         const selected = sel.has(el.id);
         if (isArrow(el)) {
            for (const which of ["from", "to"] as const) {
               const end = el[which];
               // An end bound to a missing element (a hand-edited file) is drawn loose at 0,0.
               const p = isBound(end) ? (ids.has(end.element) ? null : { x: 0, y: 0 }) : end;
               if (!p) continue;
               const id = pointId(el.id, which);
               seen.add(id);
               nodes.push(
                  cached(id, [p.x, p.y, selected, z, el], () => ({
                     id,
                     type: "point",
                     position: { x: p.x, y: p.y },
                     origin: [0.5, 0.5],
                     width: 2,
                     height: 2,
                     // See KEEP_HANDLES below.
                     measured: { width: 2, height: 2 },
                     className: "cv-point",
                     selected,
                     zIndex: z,
                     data: { el },
                  })),
               );
            }
            const bound = (which: "from" | "to") => {
               const end = el[which];
               return isBound(end) && ids.has(end.element);
            };
            edges.push({
               id: el.id,
               type: "arrow",
               source: bound("from") ? endNode(el.id, "from", el.from) : pointId(el.id, "from"),
               target: bound("to") ? endNode(el.id, "to", el.to) : pointId(el.id, "to"),
               selected,
               zIndex: z,
               interactionWidth: 18,
               data: {},
            });
            return;
         }
         // Pins float over the board in screen space (`side/PinLayer`), not as nodes.
         if (el.type === "pin") return;
         const editing = editingId === el.id;
         seen.add(el.id);
         // A task card saved bigger or smaller than the limits is drawn within them (the document is kept).
         const [w, h] = el.type === "task" ? clampTaskSize(el.w, el.h) : [el.w, el.h];
         nodes.push(
            cached(el.id, [el, selected, editing, z], () => ({
               id: el.id,
               type: (Object.hasOwn(NODE_TYPE, el.type) && NODE_TYPE[el.type]) || "placeholder",
               position: { x: el.x, y: el.y },
               // A text has auto height (and auto width while `w` is 0): React Flow measures it.
               ...(el.type === "text"
                  ? el.w > 0
                     ? { width: el.w }
                     : {}
                  : { width: w, height: h, measured: { width: w, height: h } }),
               selected,
               draggable: !editing,
               zIndex: z,
               className: editing ? "is-editing" : undefined,
               data: { el },
            })),
         );
      });
      for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
      return { nodes, edges };
   };
}
