import { cn } from "@harness/ui";
import { useViewportStore } from "@xyflow/react";
import {
   memo,
   type PointerEvent as ReactPointerEvent,
   useCallback,
   useEffect,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import { type Board, newGestureKey, useBoard } from "../board/board";
import { useBoardOptions } from "../board/boardOptions";
import { SUBCANVAS_INSET } from "../board/chrome";
import { type SideOpen, useUi } from "../board/uiState";
import { sameItems, useDocSelect } from "../board/useDocSelect";
import { isComment, isDetached, isDraggable, moveCommentOps } from "../doc/comment";
import { foldedMembers } from "../doc/frames";
import type { Pt } from "../doc/geometry";
import { anchorSpace, anchorSpot, isPin, pinSpace, pinSpot } from "../doc/pin";
import type { CanvasDoc, CommentElement, PinAnchor } from "../doc/schema";
import { cardPlace } from "../side/card";
import { DOT_ZOOM, pinSize, STACK_GAP, stackRanks } from "../side/pinState";
import { COMMENT_MAX_H, COMMENT_W, CommentDraft, CommentThread } from "./CommentThread";

/**
 * What the comment layer reads of the document: the comments, where they are, the draft's place, and
 * where the pins are (comments stack under the pins at the same spot).
 */
type CommentView = {
   comments: CommentElement[];
   /** Each comment's tip, canvas px (`pinSpot`). */
   tips: Pt[];
   /** Whether each comment is in the open subcanvas (drawn in its window). */
   inside: boolean[];
   detached: boolean[];
   /** Each pin's stack key (`${inside}:${x},${y}`) and whether it shows: comments go under them. */
   pinKeys: string[];
   pinIds: string[];
   draftTip: Pt | null;
   draftInside: boolean;
};

const samePt = (a: Pt | null, b: Pt | null) =>
   a === b || (!!a && !!b && a.x === b.x && a.y === b.y);

const sameView = (a: CommentView, b: CommentView) =>
   sameItems(a.comments, b.comments) &&
   a.tips.length === b.tips.length &&
   a.tips.every((t, i) => samePt(t, b.tips[i]!)) &&
   sameItems(a.inside, b.inside) &&
   sameItems(a.detached, b.detached) &&
   sameItems(a.pinKeys, b.pinKeys) &&
   sameItems(a.pinIds, b.pinIds) &&
   samePt(a.draftTip, b.draftTip) &&
   a.draftInside === b.draftInside;

const stackKey = (inside: boolean, p: Pt) => `${inside}:${p.x},${p.y}`;

function commentView(
   doc: CanvasDoc,
   side: SideOpen | null,
   sizes: Board["sizes"],
   open: string | null,
): CommentView {
   const comments = doc.elements.filter(isComment);
   const pins = doc.elements.filter(isPin);
   const folded = foldedMembers(doc);
   const draft = side?.kind === "commentDraft" ? side : null;
   const draftSpace = draft ? anchorSpace(doc, draft.anchor, draft.in, folded) : null;
   const inOpen = (space: string | null) => open !== null && space === open;
   return {
      comments,
      tips: comments.map((c) => pinSpot(doc, c, sizes, open)),
      inside: comments.map((c) => inOpen(pinSpace(doc, c, folded))),
      detached: comments.map((c) => isDetached(doc, c)),
      pinKeys: pins.map((p) =>
         stackKey(inOpen(pinSpace(doc, p, folded)), pinSpot(doc, p, sizes, open)),
      ),
      pinIds: pins.map((p) => p.id),
      draftTip: draft ? anchorSpot(doc, draft.anchor, sizes, draftSpace) : null,
      draftInside: inOpen(draftSpace),
   };
}

/**
 * The comments over the board (ADR 0049), in screen space: each open comment's marker (a speech
 * bubble with its message count; only a dot when zoomed far out), the card of the open comment or of
 * a new one (the comment tool C: a click or an area; "Comment" in the element menu). A resolved
 * comment shows only while the comments panel has it open. Must render inside `BoardView`.
 */
export const CommentLayer = memo(function CommentLayer() {
   const board = useBoard();
   const side = useUi(board.ui, (s) => s.side);
   const reveal = useUi(board.ui, (s) => s.revealComment);
   const resolvedPins = useUi(board.ui, (s) => s.resolved);
   const { showResolved, zoomedOut } = useBoardOptions();
   const measureTick = useUi(board.ui, (s) => s.measureTick);
   const [tx, ty, zoom] = useViewportStore((s) => s.transform);
   const width = useViewportStore((s) => s.width);
   const height = useViewportStore((s) => s.height);
   const room = { w: width, h: height };
   const screen = (p: Pt): Pt => ({ x: p.x * zoom + tx, y: p.y * zoom + ty });
   // The open subcanvas: its comments are drawn in its window, with its view (`Board.subView`).
   const open = useUi(board.ui, (s) => s.openFrame);
   const subView = useSyncExternalStore(board.subView.subscribe, board.subView.get);
   const sub = open && subView?.frame === open ? subView.transform : null;
   const subZoom = sub?.[2] ?? 1;
   const inWindow = (p: Pt): Pt =>
      sub ? { x: p.x * subZoom + sub[0], y: p.y * subZoom + sub[1] } : p;
   const onScreen = (p: Pt, inside: boolean): Pt => {
      if (!inside) return screen(p);
      const w = inWindow(p);
      return { x: w.x + SUBCANVAS_INSET.x, y: w.y + SUBCANVAS_INSET.top };
   };

   const { comments, tips, inside, detached, pinKeys, pinIds, draftTip, draftInside } =
      useDocSelect(
         board,
         // biome-ignore lint/correctness/useExhaustiveDependencies: `measureTick`: `board.sizes` changed
         useCallback(
            (doc: CanvasDoc) => commentView(doc, side, board.sizes, open),
            [board, side, open, measureTick],
         ),
         sameView,
      );
   const [hover, setHover] = useState<string | null>(null);

   // Dragging the marker of a comment on a point or an area moves it: `drag` is the offset so far,
   // screen px; the drop is one undo step. A drag is not a click (`dragged`).
   const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
   const dragged = useRef(false);
   const startDrag = (c: CommentElement, z: number, e: ReactPointerEvent) => {
      if (e.button !== 0 || !isDraggable(c)) return;
      const marker = e.currentTarget as HTMLElement;
      const sx = e.clientX;
      const sy = e.clientY;
      dragged.current = false;
      const at = (ev: PointerEvent) => ({ dx: ev.clientX - sx, dy: ev.clientY - sy });
      const move = (ev: PointerEvent) => {
         const d = at(ev);
         if (!dragged.current && Math.hypot(d.dx, d.dy) < 4) return;
         dragged.current = true;
         setDrag({ id: c.id, ...d });
      };
      const end = (ev: PointerEvent) => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", end);
         window.removeEventListener("pointercancel", end);
         setDrag(null);
         if (!dragged.current || ev.type === "pointercancel") return;
         // The press focused the marker: give the keys (Cmd+Z) back to the board.
         marker.blur();
         const d = at(ev);
         board.apply(moveCommentOps(c, Math.round(d.dx / z), Math.round(d.dy / z)), {
            undoKey: newGestureKey("comment-move"),
         });
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
   };
   const shift = (id: string, p: Pt): Pt =>
      drag?.id === id ? { x: p.x + drag.dx, y: p.y + drag.dy } : p;

   const openId = side?.kind === "comment" ? side.id : null;
   const openIndex = comments.findIndex((c) => c.id === openId);
   const openComment = openIndex >= 0 ? comments[openIndex]! : null;

   // The open comment went away (undo, its last message deleted): close its card.
   useEffect(() => {
      if (openId && !openComment) board.closeSide();
   }, [openId, openComment, board]);

   // A press outside the card and the markers closes the card.
   const cardOpen = side?.kind === "comment" || side?.kind === "commentDraft";
   useEffect(() => {
      if (!cardOpen) return;
      const down = (e: PointerEvent) => {
         const t = e.target as Element;
         if (
            t.closest?.(
               "[data-comment], [data-radix-popper-content-wrapper], [role=dialog]:not(.cv-frame-overlay)",
            )
         )
            return;
         board.closeSide();
      };
      window.addEventListener("pointerdown", down, true);
      return () => window.removeEventListener("pointerdown", down, true);
   }, [cardOpen, board]);

   // Resolved: hidden, unless open (the panel opened it, or it was resolved in its card).
   const shown = comments.map((c) => !c.resolved || c.id === openId || c.id === reveal);
   // Comments stack under the pins at the same spot (shown pins, as `SideChats` shows them).
   const hiddenPins = new Set(showResolved ? [] : resolvedPins);
   const ranks = stackRanks(
      [...pinKeys, ...comments.map((_, i) => stackKey(inside[i]!, tips[i]!))],
      [...pinIds.map((id) => !hiddenPins.has(id)), ...shown],
   ).slice(pinKeys.length);
   const dots = (z: number) => zoomedOut === "dot" && z < DOT_ZOOM;
   const down = (p: Pt, r: number, z: number): Pt => ({
      x: p.x,
      y: p.y + r * (dots(z) ? 10 + STACK_GAP : pinSize(z) + STACK_GAP),
   });

   const draft = side?.kind === "commentDraft" ? side : null;
   // The area outline: while the comment's card is open or its marker is hovered.
   const outlined: { id?: string; anchor: PinAnchor; inside: boolean }[] = [];
   if (draft && draftTip) outlined.push({ anchor: draft.anchor, inside: draftInside });
   comments.forEach((c, i) => {
      if ((c.id === openId || c.id === hover) && shown[i])
         outlined.push({ id: c.id, anchor: c.anchor, inside: inside[i]! });
   });

   const layer = (inLayer: boolean, at: (p: Pt) => Pt, z: number) => (
      <>
         {outlined.map(({ id, anchor, inside: i }) => {
            if (!("area" in anchor) || i !== inLayer) return null;
            const p = id ? shift(id, at(anchor.area)) : at(anchor.area);
            return (
               <div
                  key={JSON.stringify(anchor)}
                  aria-hidden
                  className="absolute rounded-md border-[1.5px] border-dashed border-foreground/50 bg-foreground/5"
                  style={{
                     left: p.x,
                     top: p.y,
                     width: anchor.area.w * z,
                     height: anchor.area.h * z,
                  }}
               />
            );
         })}
         {comments.map((c, i) => {
            if (inside[i] !== inLayer || !shown[i]) return null;
            const isOpen = c.id === openId;
            if (zoomedOut === "hide" && z < DOT_ZOOM && !isOpen) return null;
            return (
               <CommentMarker
                  key={c.id}
                  id={c.id}
                  tip={shift(c.id, down(at(tips[i]!), ranks[i]!, z))}
                  zoom={z}
                  dotOnly={dots(z)}
                  count={c.messages.length}
                  first={c.messages[0]?.text ?? ""}
                  detached={detached[i]!}
                  resolved={c.resolved}
                  open={isOpen}
                  draggable={isDraggable(c)}
                  dragging={drag?.id === c.id}
                  onHover={(on) => setHover(on ? c.id : null)}
                  onPointerDown={(e) => startDrag(c, z, e)}
                  onClick={() => {
                     if (dragged.current) {
                        dragged.current = false;
                        return;
                     }
                     if (isOpen) board.closeSide();
                     else board.openComment(c.id);
                  }}
               />
            );
         })}
         {draft && draftTip && draftInside === inLayer && (
            <CommentMarker
               tip={at(draftTip)}
               zoom={z}
               dotOnly={false}
               count={0}
               first=""
               detached={false}
               resolved={false}
               open
               onHover={() => {}}
               onClick={board.closeSide}
            />
         )}
      </>
   );

   const openTip = openComment
      ? shift(
           openComment.id,
           down(
              onScreen(tips[openIndex]!, inside[openIndex]!),
              ranks[openIndex]!,
              inside[openIndex] ? subZoom : zoom,
           ),
        )
      : null;
   const cardTip = draft && draftTip ? onScreen(draftTip, draftInside) : openTip;

   // As the side chats: markers under the Master Chat, the open subcanvas's over its window, the
   // card above the Master Chat.
   return (
      <>
         <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
            {layer(false, screen, zoom)}
         </div>
         {sub && (
            <div
               className="pointer-events-none absolute z-[11] overflow-hidden"
               style={{
                  left: SUBCANVAS_INSET.x,
                  right: `calc(${SUBCANVAS_INSET.x}px + var(--cv-chat-right, 0px))`,
                  top: SUBCANVAS_INSET.top,
                  bottom: SUBCANVAS_INSET.bottom,
               }}
            >
               {layer(true, inWindow, subZoom)}
            </div>
         )}
         <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
            {cardTip && (draft || openComment) && (
               <div
                  data-comment
                  className="pointer-events-auto absolute"
                  style={{
                     ...cardPlace(cardTip, COMMENT_W, COMMENT_MAX_H, room),
                     width: COMMENT_W,
                  }}
               >
                  {draft ? (
                     <CommentDraft
                        key={JSON.stringify(draft.anchor)}
                        anchor={draft.anchor}
                        onClose={board.closeSide}
                     />
                  ) : (
                     openComment && (
                        <CommentThread
                           key={openComment.id}
                           comment={openComment}
                           onClose={board.closeSide}
                        />
                     )
                  )}
               </div>
            )}
         </div>
      </>
   );
});

/**
 * One comment's marker: a speech bubble whose tip (bottom left) is at `tip` (screen px), with the
 * message count. Muted with an orange edge when detached (its element is gone). Only a dot when
 * `dotOnly`.
 */
function CommentMarker({
   id,
   tip,
   zoom,
   dotOnly,
   count,
   first,
   detached,
   resolved,
   open,
   draggable = false,
   dragging = false,
   onHover,
   onPointerDown,
   onClick,
}: {
   /** The comment's element id (none for a draft). */
   id?: string;
   tip: Pt;
   zoom: number;
   dotOnly: boolean;
   count: number;
   first: string;
   detached: boolean;
   resolved: boolean;
   open: boolean;
   /** A comment on a point or an area: its marker can be dragged to move it. */
   draggable?: boolean;
   dragging?: boolean;
   onHover: (on: boolean) => void;
   onPointerDown?: (e: ReactPointerEvent) => void;
   onClick: () => void;
}) {
   const label = `Comment${first ? `: ${first.slice(0, 80)}` : ""}${count > 1 ? `, ${count} messages` : ""}${detached ? ", on a deleted element" : ""}${resolved ? ", resolved" : ""}`;
   const look = detached
      ? "border-2 border-orange-500 bg-muted text-muted-foreground"
      : "bg-foreground text-background";
   if (dotOnly)
      return (
         <button
            type="button"
            data-comment
            data-comment-id={id}
            aria-label={label}
            className={cn(
               "pointer-events-auto absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full",
               look,
               detached && "border",
               resolved && "opacity-45",
            )}
            style={{ left: tip.x, top: tip.y }}
            onPointerDown={onPointerDown}
            onClick={onClick}
         />
      );
   const size = pinSize(zoom);
   return (
      <button
         type="button"
         data-comment
         data-comment-id={id}
         aria-label={label}
         aria-expanded={open}
         className={cn(
            "pointer-events-auto absolute flex items-center justify-center rounded-[14px_14px_14px_4px] px-1.5 text-[11px] leading-none font-semibold tabular-nums shadow-md transition-transform origin-bottom-left hover:scale-110",
            look,
            resolved && "opacity-45",
            open && "ring-2 ring-[var(--cv-sel)]",
            draggable && "cursor-grab",
            dragging && "cursor-grabbing scale-110 transition-none",
         )}
         style={{ left: tip.x, top: tip.y - size, minWidth: size, height: size }}
         onPointerEnter={() => onHover(true)}
         onPointerLeave={() => onHover(false)}
         onPointerDown={onPointerDown}
         onClick={onClick}
      >
         {count || ""}
      </button>
   );
}
