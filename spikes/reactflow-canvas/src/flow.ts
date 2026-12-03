import type { Edge, Node } from "@xyflow/react";
import { type ArrowEnd, type Doc, isArrow, isBound, type Shape } from "./doc";

// Doc -> React Flow. Loose arrow ends become tiny hidden "point" nodes so the
// arrow can still be a React Flow edge (edges need a source and a target node).

export type ShapeData = { shape: Shape };
export type FlowNode = Node<ShapeData>;

export const POINT_SEP = "::";
export const pointId = (arrowId: string, end: "from" | "to") => `${arrowId}${POINT_SEP}${end}`;
/** Owner shape of a node or edge id (point nodes belong to their arrow). */
export const ownerOf = (id: string) => id.split(POINT_SEP)[0];

const endNode = (arrowId: string, which: "from" | "to", e: ArrowEnd) => (isBound(e) ? e.shape : pointId(arrowId, which));

const cache = new Map<string, { key: unknown[]; node: FlowNode }>();

/** Reuse node objects when nothing changed, so React Flow skips work for them. */
function cached(id: string, key: unknown[], make: () => FlowNode): FlowNode {
  const hit = cache.get(id);
  if (hit && hit.key.length === key.length && hit.key.every((k, i) => k === key[i])) return hit.node;
  const node = make();
  cache.set(id, { key, node });
  return node;
}

export function toFlow(doc: Doc, selection: string[], editingId: string | null) {
  const sel = new Set(selection);
  const nodes: FlowNode[] = [];
  const edges: Edge[] = [];
  doc.shapes.forEach((s, z) => {
    if (isArrow(s)) {
      const selected = sel.has(s.id);
      for (const which of ["from", "to"] as const) {
        const e = s[which];
        if (isBound(e)) continue;
        const id = pointId(s.id, which);
        nodes.push(
          cached(id, [e.x, e.y, selected, z], () => ({
            id,
            type: "point",
            position: { x: e.x, y: e.y },
            origin: [0.5, 0.5],
            width: 2,
            height: 2,
            className: "pt-node",
            selected,
            zIndex: z,
            data: { shape: s },
          })),
        );
      }
      edges.push({
        id: s.id,
        type: "arrow",
        source: endNode(s.id, "from", s.from),
        target: endNode(s.id, "to", s.to),
        selected,
        zIndex: z,
        interactionWidth: 18,
        data: {},
      });
      return;
    }
    const selected = sel.has(s.id);
    const editing = editingId === s.id;
    nodes.push(
      cached(s.id, [s, selected, editing, z], () => ({
        id: s.id,
        type: s.type,
        position: { x: s.x, y: s.y },
        ...(s.type === "text" ? (s.w != null ? { width: s.w } : {}) : { width: s.w, height: s.h }),
        selected,
        draggable: !editing,
        zIndex: z,
        className: editing ? "is-editing" : undefined,
        data: { shape: s },
      })),
    );
  });
  return { nodes, edges };
}
