import type { VoiceTarget } from "@harness/api";
import {
   type ActionInput,
   shortText,
   useActionSource,
   useHotwords,
   watchHover,
} from "@harness/frontend-kit/voice";
import type { RefObject } from "react";
import type { Board } from "../board/board";
import { ownerOf } from "../board/flow";
import type { UiState } from "../board/uiState";
import type { CanvasDoc, CanvasElement } from "../doc/schema";
import { elementText } from "../doc/selection";
import type { UserChange } from "../store";

// The board's voice actions (ADR 0044): what the user changes, selects, edits and rests the pointer on
// while a canvas recording runs, and the elements' labels as hotwords. Only the user's changes count:
// an Agent's changes are the answer, not the question.

/** An element as an action's target: its id, the start of its text (empty: none) and its type. */
export function elementTarget(el: CanvasElement): Required<VoiceTarget> {
   return { id: el.id, label: shortText(elementText(el)), type: el.type };
}

/** Positions and sizes in whole canvas px: a drag ends between pixels. */
const px = (o: Record<string, number>) =>
   Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));

/** Several elements as one target: their ids and names. */
function manyTarget(els: readonly CanvasElement[]): Required<VoiceTarget> {
   if (els.length === 1) return elementTarget(els[0]!);
   return {
      id: els.map((e) => e.id).join(","),
      label: shortText(els.map((e) => elementText(e).trim() || e.type).join(", ")),
      type: "elements",
   };
}

/** `rect "Login" (#r1)`, or `rect (#r1)` without text. */
const named = (el: CanvasElement) => {
   const t = shortText(elementText(el));
   return `${el.type}${t ? ` "${t}"` : ""} (#${el.id})`;
};

/** Fields whose change says nothing the user meant (layout the board keeps, a fetched preview). */
const QUIET = new Set(["measured", "frameId", "preview", "createdAt", "createdBy"]);
const TEXT_FIELDS = new Set(["label", "text", "name", "title", "url"]);
const SIZE_FIELDS = new Set(["w", "h"]);
const PLACE_FIELDS = new Set(["x", "y"]);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const get = (el: CanvasElement, k: string) => (el as Record<string, unknown>)[k];

/** The voice actions of one user change, from its ops and the document before and after. */
export function opActions(c: UserChange): ActionInput[] {
   const was = new Map(c.before.elements.map((e) => [e.id, e]));
   const now = new Map(c.after.elements.map((e) => [e.id, e]));
   const gesture = c.undoKey;
   const out: ActionInput[] = [];
   const push = (a: ActionInput) => out.push(gesture === undefined ? a : { ...a, gesture });
   for (const op of c.ops) {
      switch (op.op) {
         case "create": {
            const el = now.get(op.element.id) ?? op.element;
            let text = `created ${named(el)}`;
            if (el.type === "arrow") {
               const end = (e: typeof el.from) =>
                  "element" in e && now.get(e.element) ? named(now.get(e.element)!) : null;
               const [from, to] = [end(el.from), end(el.to)];
               if (from || to) text += ` from ${from ?? "a point"} to ${to ?? "a point"}`;
            }
            out.push({ kind: "el.create", target: elementTarget(el), text });
            break;
         }
         case "update": {
            const a = was.get(op.id);
            const b = now.get(op.id);
            if (!a || !b) break;
            const changed = [...Object.keys(op.patch), ...(op.unset ?? [])].filter(
               (k) => !QUIET.has(k) && !same(get(a, k), get(b, k)),
            );
            if (!changed.length) break;
            const target = elementTarget(b);
            const styleA = (a.style ?? {}) as Record<string, unknown>;
            const styleB = (b.style ?? {}) as Record<string, unknown>;
            const rest: string[] = [];
            for (const k of changed) {
               if (TEXT_FIELDS.has(k))
                  push({
                     kind: "el.edit",
                     target,
                     detail: {
                        field: k,
                        before: String(get(a, k) ?? ""),
                        after: String(get(b, k) ?? ""),
                     },
                  });
               else if (k === "style") {
                  if (!same(styleA.color, styleB.color))
                     out.push({
                        kind: "el.color",
                        target,
                        detail: {
                           from: String(styleA.color ?? "default"),
                           to: String(styleB.color ?? "default"),
                        },
                     });
                  for (const s of Object.keys({ ...styleA, ...styleB }))
                     if (s !== "color" && !same(styleA[s], styleB[s])) rest.push(s);
               } else if (!SIZE_FIELDS.has(k) && !PLACE_FIELDS.has(k)) rest.push(k);
            }
            if (changed.some((k) => SIZE_FIELDS.has(k)))
               push({
                  kind: "el.resize",
                  target,
                  detail: px({ fromW: a.w, fromH: a.h, toW: b.w, toH: b.h }),
                  text: `resized ${named(b)} to ${Math.round(b.w)} x ${Math.round(b.h)}`,
               });
            else if (changed.some((k) => PLACE_FIELDS.has(k)))
               push({
                  kind: "el.move",
                  target,
                  detail: px({ fromX: a.x, fromY: a.y, toX: b.x, toY: b.y }),
               });
            if (rest.length)
               push({
                  kind: "el.update",
                  target,
                  detail: { fields: rest.join(", ") },
                  text: `changed ${rest.join(", ")} of ${named(b)}`,
               });
            break;
         }
         case "move": {
            const els = op.ids.flatMap((id) => now.get(id) ?? []);
            const first = els[0] && was.get(els[0].id);
            if (!first) break;
            push({
               kind: "el.move",
               target: manyTarget(els),
               detail: px({ fromX: first.x, fromY: first.y, toX: els[0]!.x, toY: els[0]!.y }),
            });
            break;
         }
         case "connect": {
            const arrow = now.get(op.id);
            if (!arrow) break;
            const to = "element" in op.target ? now.get(op.target.element) : undefined;
            push({
               kind: "el.connect",
               target: elementTarget(arrow),
               detail: { end: op.end, ...(to && { to: to.id }) },
               text: to
                  ? `connected the ${op.end} end of ${named(arrow)} to ${named(to)}`
                  : `moved the ${op.end} end of ${named(arrow)}`,
            });
            break;
         }
         case "delete":
            for (const id of op.ids) {
               const el = was.get(id);
               if (el) out.push({ kind: "el.delete", target: elementTarget(el) });
            }
            break;
         case "reorder": {
            const els = op.ids.flatMap((id) => now.get(id) ?? []);
            if (!els.length) break;
            const where =
               op.to === "front" ? "to the front" : op.to === "back" ? "to the back" : "in z-order";
            out.push({
               kind: "el.reorder",
               target: manyTarget(els),
               text: `moved ${els.map(named).join(", ")} ${where}`,
            });
            break;
         }
      }
   }
   return out;
}

/** Selected and deselected elements between two selections (several at once: one action each way). */
export function selectionActions(
   before: readonly string[],
   after: readonly string[],
   doc: CanvasDoc,
   at?: number,
): ActionInput[] {
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const els = (ids: readonly string[], not: readonly string[]) =>
      ids.filter((id) => !not.includes(id)).flatMap((id) => byId.get(id) ?? []);
   const out: ActionInput[] = [];
   const added = els(after, before);
   const removed = els(before, after);
   if (removed.length) out.push({ kind: "el.deselect", target: manyTarget(removed), at });
   if (added.length) out.push({ kind: "el.select", target: manyTarget(added), at });
   return out;
}

/** The edit mode and the open subcanvas between two board states. */
function modeActions(a: UiState, b: UiState, doc: CanvasDoc): ActionInput[] {
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const out: ActionInput[] = [];
   const editing = b.editing && byId.get(b.editing.id);
   if (editing && b.editing?.id !== a.editing?.id)
      out.push({
         kind: "el.editing",
         target: elementTarget(editing),
         text: `started editing ${named(editing)}`,
      });
   if (b.openFrame !== a.openFrame) {
      const frame = byId.get(b.openFrame ?? a.openFrame ?? "");
      if (frame)
         out.push({
            kind: b.openFrame ? "frame.open" : "frame.close",
            target: elementTarget(frame),
            text: `${b.openFrame ? "opened" : "closed"} ${named(frame)}`,
         });
   }
   return out;
}

/** A selection settles this long after its last change (a marquee drag goes on). */
const SELECTION_SETTLE_MS = 250;

/**
 * Starts the board's voice sources while a canvas recording runs: user changes in the store, selection
 * and edit mode in the board state, and hovers on elements under `root`. Returns the stop.
 */
export function watchBoard(
   board: Board,
   root: HTMLElement | null,
   emit: (a: ActionInput) => void,
): () => void {
   const offChange = board.store.onUserChange((c) => {
      for (const a of opActions(c)) emit(a);
   });
   let ui = board.ui.get();
   // Selection: from where it was when it began to change, to where it settled.
   let selFrom: { ids: readonly string[]; at: number } | null = null;
   let timer: ReturnType<typeof setTimeout> | undefined;
   const settle = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!selFrom) return;
      const { ids, at } = selFrom;
      selFrom = null;
      for (const a of selectionActions(ids, board.ui.get().selection, board.doc(), at)) emit(a);
   };
   const offUi = board.ui.subscribe(() => {
      const next = board.ui.get();
      if (next === ui) return;
      if (next.selection !== ui.selection) {
         selFrom ??= { ids: ui.selection, at: performance.now() };
         clearTimeout(timer);
         timer = setTimeout(settle, SELECTION_SETTLE_MS);
      }
      for (const a of modeActions(ui, next, board.doc())) emit(a);
      ui = next;
   });
   const offHover = root
      ? watchHover(
           root,
           (el) => {
              const node = el.closest<HTMLElement>(
                 ".react-flow__node[data-id], .react-flow__edge[data-id]",
              );
              const id = node?.dataset.id;
              const found = id ? board.find(ownerOf(id)) : undefined;
              return found ? elementTarget(found) : null;
           },
           emit,
        )
      : () => {};
   return () => {
      // A selection still settling when the recording stops still counts.
      if (timer !== undefined) settle();
      offChange();
      offUi();
      offHover();
   };
}

/** What is active on the board now (the live text shows it): the element being edited, else the selection. */
export function boardContext(ui: UiState, doc: CanvasDoc): string | null {
   if (!ui.editing && !ui.selection.length) return null;
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const editing = ui.editing && byId.get(ui.editing.id);
   if (editing) return `Editing ${named(editing)}`;
   const selected = ui.selection.flatMap((id) => byId.get(id) ?? []);
   if (selected.length === 1) return `Selected ${named(selected[0]!)}`;
   if (selected.length > 1) return `Selected ${selected.length} elements`;
   return null;
}

/** The board's voice actions and hotwords while it is on screen. `root`: the board's element (hovers). */
export function useBoardVoice(board: Board, root: RefObject<HTMLElement | null>) {
   useActionSource(
      "canvas",
      (emit) => watchBoard(board, root.current, emit),
      () => boardContext(board.ui.get(), board.doc()),
   );
   useHotwords("canvas", () => ({
      labels: board.doc().elements.flatMap((el) => {
         const label = shortText(elementText(el));
         return label ? [{ id: el.id, label }] : [];
      }),
   }));
}
