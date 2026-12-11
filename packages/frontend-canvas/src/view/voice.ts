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

// The board's voice actions (ADR 0047): what the user changes, selects, edits and rests the pointer on
// while a canvas recording runs, and the elements' labels as hotwords. Only the user's changes count:
// an Agent's changes are the answer, not the question.

/** An element's text for voice actions. */
export type TextOf = (el: CanvasElement) => string;

/** A note's first line, without Markdown marks: its title as people see it (empty: none). */
export function noteTitle(md: string | undefined): string {
   const line = md?.split("\n").find((l) => l.trim()) ?? "";
   return line
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|>\s*|\d+[.)]\s+)/, "")
      .replace(/[*_`~]/g, "")
      .trim();
}

/**
 * The board's element text for voice: a note's first line (its file name, like `note-mxiu.md`, means
 * nothing to people), else `elementText`.
 */
export function boardText(board: Board): TextOf {
   return (el) =>
      el.type === "note" ? noteTitle(board.store.notes.text(el.path)) : elementText(el);
}

/** An element as an action's target: its id, the start of its text (empty: none) and its type. */
export function elementTarget(el: CanvasElement, t: TextOf = elementText): Required<VoiceTarget> {
   return { id: el.id, label: shortText(t(el)), type: el.type };
}

/** Positions and sizes in whole canvas px: a drag ends between pixels. */
const px = (o: Record<string, number>) =>
   Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));

/** Several elements as one target: their ids and names. */
function manyTarget(els: readonly CanvasElement[], t: TextOf): Required<VoiceTarget> {
   if (els.length === 1) return elementTarget(els[0]!, t);
   return {
      id: els.map((e) => e.id).join(","),
      label: shortText(els.map((e) => t(e).trim() || e.type).join(", ")),
      type: "elements",
   };
}

/** `rect "Login" (#r1)`, or `rect (#r1)` without text. */
const named = (el: CanvasElement, t: TextOf) => {
   const s = shortText(t(el));
   return `${el.type}${s ? ` "${s}"` : ""} (#${el.id})`;
};

/** Fields whose change says nothing the user meant (layout the board keeps, a fetched preview). */
const QUIET = new Set(["measured", "frameId", "preview", "createdAt", "createdBy"]);
const TEXT_FIELDS = new Set(["label", "text", "name", "title", "url"]);
const SIZE_FIELDS = new Set(["w", "h"]);
const PLACE_FIELDS = new Set(["x", "y"]);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const get = (el: CanvasElement, k: string) => (el as Record<string, unknown>)[k];

/** The voice actions of one user change, from its ops and the document before and after. */
export function opActions(c: UserChange, t: TextOf = elementText): ActionInput[] {
   const was = new Map(c.before.elements.map((e) => [e.id, e]));
   const now = new Map(c.after.elements.map((e) => [e.id, e]));
   const gesture = c.undoKey;
   const out: ActionInput[] = [];
   const push = (a: ActionInput) => out.push(gesture === undefined ? a : { ...a, gesture });
   for (const op of c.ops) {
      switch (op.op) {
         case "create": {
            const el = now.get(op.element.id) ?? op.element;
            let text = `created ${named(el, t)}`;
            if (el.type === "arrow") {
               const end = (e: typeof el.from) =>
                  "element" in e && now.get(e.element) ? named(now.get(e.element)!, t) : null;
               const [from, to] = [end(el.from), end(el.to)];
               if (from || to) text += ` from ${from ?? "a point"} to ${to ?? "a point"}`;
            }
            out.push({ kind: "el.create", target: elementTarget(el, t), text });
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
            const target = elementTarget(b, t);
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
                  text: `resized ${named(b, t)} to ${Math.round(b.w)} x ${Math.round(b.h)}`,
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
                  text: `changed ${rest.join(", ")} of ${named(b, t)}`,
               });
            break;
         }
         case "move": {
            const els = op.ids.flatMap((id) => now.get(id) ?? []);
            const first = els[0] && was.get(els[0].id);
            if (!first) break;
            push({
               kind: "el.move",
               target: manyTarget(els, t),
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
               target: elementTarget(arrow, t),
               detail: { end: op.end, ...(to && { to: to.id }) },
               text: to
                  ? `connected the ${op.end} end of ${named(arrow, t)} to ${named(to, t)}`
                  : `moved the ${op.end} end of ${named(arrow, t)}`,
            });
            break;
         }
         case "delete":
            for (const id of op.ids) {
               const el = was.get(id);
               if (el) out.push({ kind: "el.delete", target: elementTarget(el, t) });
            }
            break;
         case "reorder": {
            const els = op.ids.flatMap((id) => now.get(id) ?? []);
            if (!els.length) break;
            const where =
               op.to === "front" ? "to the front" : op.to === "back" ? "to the back" : "in z-order";
            out.push({
               kind: "el.reorder",
               target: manyTarget(els, t),
               text: `moved ${els.map((e) => named(e, t)).join(", ")} ${where}`,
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
   t: TextOf = elementText,
): ActionInput[] {
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const els = (ids: readonly string[], not: readonly string[]) =>
      ids.filter((id) => !not.includes(id)).flatMap((id) => byId.get(id) ?? []);
   const out: ActionInput[] = [];
   const added = els(after, before);
   const removed = els(before, after);
   if (removed.length) out.push({ kind: "el.deselect", target: manyTarget(removed, t), at });
   if (added.length) out.push({ kind: "el.select", target: manyTarget(added, t), at });
   return out;
}

/** The edit mode and the open subcanvas between two board states. */
function modeActions(a: UiState, b: UiState, doc: CanvasDoc, t: TextOf): ActionInput[] {
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const out: ActionInput[] = [];
   const editing = b.editing && byId.get(b.editing.id);
   if (editing && b.editing?.id !== a.editing?.id)
      out.push({
         kind: "el.editing",
         target: elementTarget(editing, t),
         text: `started editing ${named(editing, t)}`,
      });
   if (b.openFrame !== a.openFrame) {
      const frame = byId.get(b.openFrame ?? a.openFrame ?? "");
      if (frame)
         out.push({
            kind: b.openFrame ? "frame.open" : "frame.close",
            target: elementTarget(frame, t),
            text: `${b.openFrame ? "opened" : "closed"} ${named(frame, t)}`,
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
   const t = boardText(board);
   const offChange = board.store.onUserChange((c) => {
      for (const a of opActions(c, t)) emit(a);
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
      for (const a of selectionActions(ids, board.ui.get().selection, board.doc(), at, t)) emit(a);
   };
   const offUi = board.ui.subscribe(() => {
      const next = board.ui.get();
      if (next === ui) return;
      if (next.selection !== ui.selection) {
         selFrom ??= { ids: ui.selection, at: performance.now() };
         clearTimeout(timer);
         timer = setTimeout(settle, SELECTION_SETTLE_MS);
      }
      for (const a of modeActions(ui, next, board.doc(), t)) emit(a);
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
              return found ? elementTarget(found, t) : null;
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
export function boardContext(ui: UiState, doc: CanvasDoc, t: TextOf = elementText): string | null {
   if (!ui.editing && !ui.selection.length) return null;
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const editing = ui.editing && byId.get(ui.editing.id);
   if (editing) return `Editing ${named(editing, t)}`;
   const selected = ui.selection.flatMap((id) => byId.get(id) ?? []);
   if (selected.length === 1) return `Selected ${named(selected[0]!, t)}`;
   if (selected.length > 1) return `Selected ${selected.length} elements`;
   return null;
}

/** The board's voice actions and hotwords while it is on screen. `root`: the board's element (hovers). */
export function useBoardVoice(board: Board, root: RefObject<HTMLElement | null>) {
   useActionSource(
      "canvas",
      (emit) => watchBoard(board, root.current, emit),
      () => boardContext(board.ui.get(), board.doc(), boardText(board)),
   );
   useHotwords("canvas", () => {
      const t = boardText(board);
      return {
         labels: board.doc().elements.flatMap((el) => {
            const label = shortText(t(el));
            return label ? [{ id: el.id, label }] : [];
         }),
      };
   });
}
