import { frameIdOf } from "../doc/frames";
import { groupsOf } from "../doc/groups";
import { newId } from "../doc/make";
import { parseValue } from "../doc/parse";
import { isMarker } from "../doc/pin";
import {
   type ArrowEnd,
   type CanvasDoc,
   type CanvasElement,
   centerOf,
   isArrow,
   isBound,
   NO_TERMINAL,
} from "../doc/schema";

// Copy and paste of board elements (ADR 0040): the copied elements as JSON text on the clipboard.
// Arrows between copied elements stay bound to the copies; an end bound to an element that was not
// copied becomes a loose end where that element's center was. A note copy still names the original's
// file and a terminal copy has no shell: `Board` gives the note a copy of its file before placing it.
// The text also names the Session copied from and carries the text of copied notes and html, so a
// board of another Session can make its own files (`Board.placeCopies`).

/** Marks the clipboard text as elements of a board. */
const MARK = "harness-canvas";

/** Where copied elements came from: the Session, and the text of copied notes and html by path. */
export type ClipOrigin = { session: string; texts: Record<string, string> };

/**
 * The clipboard text for the elements `ids` (kept in z-order); null when none of them exist.
 * `origin`: the copying board's Session and its notes' text (left out in tests of elements alone).
 */
export function toClipboard(
   doc: CanvasDoc,
   ids: readonly string[],
   origin?: ClipOrigin,
): string | null {
   const picked = new Set(ids);
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const loose = (end: ArrowEnd): ArrowEnd => {
      if (!isBound(end) || picked.has(end.element)) return end;
      const target = byId.get(end.element);
      return target ? centerOf(target) : { x: 0, y: 0 };
   };
   const elements = doc.elements
      .filter((e) => picked.has(e.id))
      .map((e) => (isArrow(e) ? { ...e, from: loose(e.from), to: loose(e.to) } : e));
   if (!elements.length) return null;
   return JSON.stringify({ [MARK]: 1, ...origin, elements });
}

/** The origin clipboard text names; null for text of an older build (or not elements of a board). */
export function clipOrigin(text: string): ClipOrigin | null {
   let v: unknown;
   try {
      v = JSON.parse(text);
   } catch {
      return null;
   }
   const o = v as { [MARK]?: unknown; session?: unknown; texts?: unknown } | null;
   if (typeof o !== "object" || o === null || o[MARK] !== 1 || typeof o.session !== "string")
      return null;
   const texts: Record<string, string> = {};
   if (typeof o.texts === "object" && o.texts !== null)
      for (const [k, t] of Object.entries(o.texts)) if (typeof t === "string") texts[k] = t;
   return { session: o.session, texts };
}

/**
 * New elements from clipboard text: new ids, moved by `offset`, made now by the user. Null when the
 * text is not elements of a board (or one of them is invalid).
 */
export function fromClipboard(text: string, offset: number): CanvasElement[] | null {
   let value: unknown;
   try {
      value = JSON.parse(text);
   } catch {
      return null;
   }
   const v = value as { [MARK]?: unknown; elements?: unknown } | null;
   if (typeof v !== "object" || v === null || v[MARK] !== 1 || !Array.isArray(v.elements))
      return null;
   // Checked like a file: valid elements and unique ids.
   const parsed = parseValue({ version: 1, elements: v.elements });
   if (!parsed.ok) return null;
   const els = parsed.doc.elements;
   const idMap = new Map(els.map((e) => [e.id, newId(e.type)]));
   // Copies are their own Groups: each Group id gets a new one.
   const groupMap = new Map<string, string>();
   const regroup = (e: CanvasElement) => {
      const gs = groupsOf(e);
      if (!gs.length) return {};
      return {
         groups: gs.map((g) => {
            if (!groupMap.has(g)) groupMap.set(g, newId("group"));
            return groupMap.get(g)!;
         }),
      };
   };
   const now = Date.now();
   const shift = (end: ArrowEnd): ArrowEnd => {
      if (!isBound(end)) return { x: end.x + offset, y: end.y + offset };
      const to = idMap.get(end.element);
      return to ? { element: to } : end;
   };
   // Copies of elements in a copied frame are in the copy; the others are in no frame (the board
   // puts them in the frame they land in).
   const reframe = (e: CanvasElement) => {
      const f = frameIdOf(e);
      const to = f && idMap.get(f);
      return to ? { frameId: to } : {};
   };
   const out: CanvasElement[] = [];
   for (const src of els) {
      // A pin is a side chat's place: a copy would point at the same chat. A comment is the user's
      // thread at one place. Neither is copied.
      if (isMarker(src)) continue;
      const { frameId: _, ...rest } = src as CanvasElement & { frameId?: string };
      const e = rest as CanvasElement;
      const common = {
         id: idMap.get(e.id)!,
         x: e.x + offset,
         y: e.y + offset,
         createdAt: now,
         createdBy: "user",
         ...regroup(e),
         ...reframe(src),
      };
      // A terminal copy gets no shell: the original keeps its own ("Start a new shell" on the copy).
      out.push(
         isArrow(e)
            ? { ...e, ...common, from: shift(e.from), to: shift(e.to) }
            : e.type === "terminal"
              ? { ...e, ...common, terminalId: NO_TERMINAL }
              : { ...e, ...common },
      );
   }
   return out;
}

/**
 * One card per task per board (ADR 0041): drops pasted task cards whose task already has a card on
 * the board (or earlier in the paste). An arrow bound to a dropped card binds to the card that
 * stays. `existing`: the cards already on the board that the paste named, to select instead.
 */
export function oneCardPerTask(
   doc: CanvasDoc,
   els: readonly CanvasElement[],
): { els: CanvasElement[]; existing: string[] } {
   const cardOf = new Map<string, string>();
   for (const e of doc.elements)
      if (e.type === "task" && !cardOf.has(e.taskId)) cardOf.set(e.taskId, e.id);
   const onBoard = new Set(cardOf.values());
   const replaced = new Map<string, string>();
   const existing = new Set<string>();
   for (const e of els) {
      if (e.type !== "task") continue;
      const card = cardOf.get(e.taskId);
      if (card) {
         replaced.set(e.id, card);
         if (onBoard.has(card)) existing.add(card);
      } else cardOf.set(e.taskId, e.id);
   }
   if (!replaced.size) return { els: [...els], existing: [] };
   const rebind = (end: ArrowEnd): ArrowEnd =>
      isBound(end) && replaced.has(end.element) ? { element: replaced.get(end.element)! } : end;
   return {
      els: els
         .filter((e) => !replaced.has(e.id))
         .map((e) => (isArrow(e) ? { ...e, from: rebind(e.from), to: rebind(e.to) } : e)),
      existing: [...existing],
   };
}
