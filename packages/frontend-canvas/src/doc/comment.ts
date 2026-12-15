import type { Sizes } from "./geometry";
import { newId } from "./make";
import type { Op } from "./ops";
import { anchorLabel, anchorSpot, PIN_SIZE } from "./pin";
import type { CanvasDoc, CanvasElement, CommentElement, CommentMessage, PinAnchor } from "./schema";

// A comment is the user's thread of plain-text notes on the board: on an element, a point or an
// area, placed like a pin (`doc/pin.ts`: `pinSpot`, `pinBox`, `pinSpace` take comments too). No Agent
// and no Thread. On an element that is gone it is detached: it stays at its last spot (the `delete`
// op keeps its anchor and sets its box there), and undo links it again. Each change is one op, so
// one undo step.

export const isComment = (e: CanvasElement): e is CommentElement => e.type === "comment";

/** Whether a comment is on an element that is gone (computed, not stored). */
export const isDetached = (doc: CanvasDoc, c: CommentElement) =>
   "element" in c.anchor &&
   !doc.elements.some((e) => "element" in c.anchor && e.id === c.anchor.element);

const message = (text: string, at: number): CommentMessage => ({ id: newId("msg"), text, at });

/**
 * A new comment with its first message `text` (trimmed), placed at its anchor's spot. `space`: the
 * subcanvas it is made in (kept as `frameId` for a point or an area). Null for an empty text.
 */
export function makeComment(
   doc: CanvasDoc,
   anchor: PinAnchor,
   text: string,
   sizes?: Sizes,
   space: string | null = null,
   at = Date.now(),
): CommentElement | null {
   const t = text.trim();
   if (!t) return null;
   const p = anchorSpot(doc, anchor, sizes, space) ?? { x: 0, y: 0 };
   return {
      id: newId("comment"),
      type: "comment",
      x: p.x,
      y: p.y - PIN_SIZE,
      w: PIN_SIZE,
      h: PIN_SIZE,
      style: {},
      createdAt: at,
      createdBy: "user",
      anchor,
      messages: [message(t, at)],
      resolved: false,
      ...(space && !("element" in anchor) ? { frameId: space } : {}),
   };
}

const setMessages = (c: CommentElement, messages: CommentMessage[]): Op[] => [
   { op: "update", id: c.id, patch: { messages } },
];

/** Adds a reply `text` (trimmed); none for an empty text. */
export function replyOps(c: CommentElement, text: string, at = Date.now()): Op[] {
   const t = text.trim();
   return t ? setMessages(c, [...c.messages, message(t, at)]) : [];
}

/**
 * Sets the text of message `id` (trimmed) and marks it edited. None when the text is empty or the
 * same, or there is no such message.
 */
export function editMessageOps(c: CommentElement, id: string, text: string, at = Date.now()): Op[] {
   const t = text.trim();
   const old = c.messages.find((m) => m.id === id);
   if (!t || !old || old.text === t) return [];
   return setMessages(
      c,
      c.messages.map((m) => (m.id === id ? { ...m, text: t, edited: at } : m)),
   );
}

/** Removes message `id`; removing the last one deletes the comment. None for no such message. */
export function deleteMessageOps(c: CommentElement, id: string): Op[] {
   if (!c.messages.some((m) => m.id === id)) return [];
   const rest = c.messages.filter((m) => m.id !== id);
   return rest.length ? setMessages(c, rest) : [{ op: "delete", ids: [c.id] }];
}

/** Marks the comment resolved or open again. None when it already is. */
export const resolveOps = (c: CommentElement, resolved: boolean): Op[] =>
   c.resolved === resolved ? [] : [{ op: "update", id: c.id, patch: { resolved } }];

/** Whether the user can drag a comment's marker: one on a point or an area (not on an element). */
export const isDraggable = (c: CommentElement) => !("element" in c.anchor);

/**
 * Moves a comment on a point or an area by `dx`, `dy` (canvas px, or local in its subcanvas): its
 * anchor and its marker box. None for a comment on an element (it follows the element) or no move.
 */
export function moveCommentOps(c: CommentElement, dx: number, dy: number): Op[] {
   const a = c.anchor;
   if ((!dx && !dy) || "element" in a) return [];
   const anchor: PinAnchor =
      "area" in a
         ? { area: { ...a.area, x: a.area.x + dx, y: a.area.y + dy } }
         : { x: a.x + dx, y: a.y + dy };
   return [{ op: "update", id: c.id, patch: { anchor, x: c.x + dx, y: c.y + dy } }];
}

/** Where a comment is, for its card's header: "on Bike trip", "on a point", "on a deleted element". */
export const commentLabel = (doc: CanvasDoc, c: CommentElement) => anchorLabel(doc, c.anchor);
