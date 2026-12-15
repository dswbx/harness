import type { TaskDepKind } from "@harness/api";
import type { Edge, Node } from "@xyflow/react";
import { clipBox, clipInset, foldedMembers, frameTree, isFrame } from "../doc/frames";
import { isMarker } from "../doc/pin";
import {
   type ArrowEnd,
   boxOf,
   type CanvasDoc,
   type CanvasElement,
   drawnSize,
   isArrow,
   isBound,
} from "../doc/schema";
import type { DepLine } from "./deps";
import type { LinearLine, LinearLineKind } from "./linearLinks";

// Document -> React Flow nodes and edges. React Flow only draws: the document is the truth. A loose
// arrow end becomes a tiny hidden "point" node, because a React Flow edge needs a node at each end;
// it is selectable and draggable, so marquee and multi-move carry loose ends along. Pins are not
// nodes: the side chat layer draws them. Frames are drawn behind every other element, a parent behind
// its children; descendants of a collapsed frame are not drawn (their arrows end at its card), and
// members of open frames are clipped to the box those frames share while not selected. Dependency Lines (`deps.ts`) are edges of type `dep` between
// task cards, under all elements; they are not in the document, and a click selects one in the
// board's ui state (`depLine`), not as an element. Linear relation lines (`linearLinks.ts`) are
// edges of type `linear` between Linear links, drawn the same way, read only.

export type ElementData = { el: CanvasElement };
export type FlowNode = Node<ElementData>;
/** `kind`: a Dependency Line's or Linear line's kind (arrows have no data). */
export type FlowEdge = Edge<{ kind?: TaskDepKind | LinearLineKind }>;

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
   diff: "diff",
   link: "link",
   brace: "brace",
   icon: "icon",
   frame: "frame",
   task: "task",
};

/**
 * `only`: the frame overlay's subcanvas (only its descendants are drawn, and the arrows between
 * them). `marquee`: a marquee is being
 * drawn (open frames are not picked). `depLines`: the Dependency Lines between task cards (edges).
 * `linearLines`: the relation lines between Linear links (edges).
 */
export type FlowOpts = {
   only?: string;
   marquee?: boolean;
   depLines?: readonly DepLine[];
   linearLines?: readonly LinearLine[];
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
   // Edges too: React Flow renders an edge again when its object is new.
   const edgeCache = new Map<string, { key: unknown[]; node: FlowEdge }>();

   function remember<T>(
      store: Map<string, { key: unknown[]; node: T }>,
      id: string,
      key: unknown[],
      make: () => T,
   ): T {
      const hit = store.get(id);
      if (hit && hit.key.length === key.length && hit.key.every((k, i) => k === key[i]))
         return hit.node;
      const node = make();
      store.set(id, { key, node });
      return node;
   }
   const cached = (id: string, key: unknown[], make: () => FlowNode) =>
      remember(cache, id, key, make);
   const cachedEdge = (id: string, key: unknown[], make: () => FlowEdge) =>
      remember(edgeCache, id, key, make);

   return function toFlow(
      doc: CanvasDoc,
      selection: readonly string[],
      editingId: string | null,
      opts: FlowOpts = {},
   ): { nodes: FlowNode[]; edges: FlowEdge[] } {
      const sel = new Set(selection);
      const { only, marquee = false, depLines = [], linearLines = [] } = opts;
      const frames = new Map(doc.elements.flatMap((e) => (isFrame(e) ? [[e.id, e] as const] : [])));
      // The board: descendants of collapsed frames are folded into the card. The overlay: only the
      // descendants of its subcanvas (inner frames too).
      const all = foldedMembers(doc);
      const folded = only ? new Map<string, string>() : all;
      const shown = (e: CanvasElement) => (only ? all.get(e.id) === only : !folded.has(e.id));
      const ids = new Set(doc.elements.flatMap((e) => (shown(e) ? [e.id] : [])));
      // The node an arrow end bound to `id` meets: the element, or the card it is folded into.
      const nodeOf = (id: string) => folded.get(id) ?? id;
      const nodes: FlowNode[] = [];
      const seen = new Set<string>();
      const seenEdges = new Set<string>();
      const edges: FlowEdge[] = [];
      // A line meets the card at each end, or the collapsed frame's card the card is folded into.
      // The overlay draws only lines between its members. A line with both ends in one card is not
      // drawn, and lines that meet at the same two nodes are drawn once (the first one's id).
      const lineSeen = new Set<string>();
      const lines = [
         ...depLines.map((l) => ({ ...l, type: "dep" })),
         ...linearLines.map((l) => ({ ...l, type: "linear" })),
      ];
      for (const l of lines) {
         if (only && !(ids.has(l.from) && ids.has(l.to))) continue;
         const source = nodeOf(l.from);
         const target = nodeOf(l.to);
         if (source === target) continue;
         const pair = `${source}>${target}:${l.type}:${l.kind}`;
         if (lineSeen.has(pair)) continue;
         lineSeen.add(pair);
         seenEdges.add(l.id);
         edges.push(
            cachedEdge(l.id, [source, target, l.kind], () => ({
               id: l.id,
               type: l.type,
               source,
               target,
               selectable: false,
               focusable: false,
               deletable: false,
               zIndex: -1,
               data: { kind: l.kind },
            })),
         );
      }
      const n = doc.elements.length;
      // Open frames sit behind all else, a parent behind its children: each depth has its own band.
      const { depth } = frameTree(doc);
      let maxDepth = 0;
      for (const f of frames.values()) maxDepth = Math.max(maxDepth, depth.get(f.id) ?? 0);
      doc.elements.forEach((el, z) => {
         const selected = sel.has(el.id);
         if (isArrow(el)) {
            const boundTo = (end: ArrowEnd) => (isBound(end) ? end.element : null);
            const ends = [boundTo(el.from), boundTo(el.to)];
            if (only) {
               // In the overlay: arrows in the frame, or between members, with no end outside it.
               const between = ends.every((e) => e !== null && ids.has(e));
               if (!(shown(el) || between) || ends.some((e) => e !== null && !ids.has(e))) return;
            } else {
               if (folded.has(el.id)) return;
               // Both ends folded into the same card: nothing to draw.
               const [a, b] = ends.map((e) => (e && folded.has(e) ? folded.get(e)! : null));
               if (a && a === b) return;
            }
            for (const which of ["from", "to"] as const) {
               const end = el[which];
               // An end bound to a missing element (a hand-edited file) is drawn loose at 0,0.
               const p = isBound(end)
                  ? ids.has(nodeOf(end.element))
                     ? null
                     : { x: 0, y: 0 }
                  : end;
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
               return isBound(end) && ids.has(nodeOf(end.element));
            };
            const endOf = (which: "from" | "to") =>
               bound(which) ? nodeOf(endNode(el.id, which, el[which])) : pointId(el.id, which);
            const source = endOf("from");
            const target = endOf("to");
            seenEdges.add(el.id);
            edges.push(
               cachedEdge(el.id, [source, target, selected, z], () => ({
                  id: el.id,
                  type: "arrow",
                  source,
                  target,
                  selected,
                  zIndex: z,
                  interactionWidth: 18,
                  data: {},
               })),
            );
            return;
         }
         // Pins and comments float over the board in screen space, not as nodes.
         if (isMarker(el) || !ids.has(el.id)) return;
         const editing = editingId === el.id;
         // A member of open frames is clipped to the box they share while not selected (`clipBox`).
         const cb = selected ? null : clipBox(doc, el.id, frames);
         const clip = cb ? clipInset(cb, boxOf(el)) : null;
         const zIndex =
            isFrame(el) && !el.collapsed ? z - n * (maxDepth + 1 - (depth.get(el.id) ?? 0)) : z;
         const box = boxOf(el);
         const pickable = !(marquee && isFrame(el));
         seen.add(el.id);
         // A task card saved bigger or smaller than the limits is drawn within them (the document is kept).
         const { w, h } = drawnSize(el);
         nodes.push(
            cached(el.id, [el, selected, editing, zIndex, clip, pickable], () => ({
               id: el.id,
               type: (Object.hasOwn(NODE_TYPE, el.type) && NODE_TYPE[el.type]) || "placeholder",
               position: { x: el.x, y: el.y },
               // A text has auto height (and auto width while `w` is 0): React Flow measures it.
               ...(el.type === "text"
                  ? el.w > 0
                     ? { width: el.w }
                     : {}
                  : {
                       width: el.type === "task" ? w : box.w,
                       height: el.type === "task" ? h : box.h,
                       measured: {
                          width: el.type === "task" ? w : box.w,
                          height: el.type === "task" ? h : box.h,
                       },
                    }),
               selected,
               // Only ever false here: left unset, the board's `elementsSelectable` and `nodesDraggable`
               // decide (both off with Space held or the hand tool, so a drag on an element pans).
               ...(pickable ? {} : { selectable: false }),
               ...(editing ? { draggable: false } : {}),
               // Open frames behind everything else; a collapsed frame's card is an element.
               zIndex,
               className: editing ? "is-editing" : undefined,
               ...(clip ? { style: { clipPath: clip } } : {}),
               data: { el },
            })),
         );
      });
      for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
      for (const id of edgeCache.keys()) if (!seenEdges.has(id)) edgeCache.delete(id);
      return { nodes, edges };
   };
}
