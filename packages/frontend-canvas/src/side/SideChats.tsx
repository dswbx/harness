import type { SessionApi } from "@harness/api";
import { useStoredValue } from "@harness/api";
import { type ThreadState, threadState } from "@harness/frontend-kit/state";
import { Button, cn, useDragDelta } from "@harness/ui";
import { useViewportStore } from "@xyflow/react";
import {
   memo,
   type ReactNode,
   type PointerEvent as ReactPointerEvent,
   useCallback,
   useEffect,
   useMemo,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import { type Board, useBoard } from "../board/board";
import { SUBCANVAS_INSET } from "../board/chrome";
import { type SideOpen, useUi } from "../board/uiState";
import { sameItems, useDocSelect } from "../board/useDocSelect";
import { foldedMembers } from "../doc/frames";
import type { Pt } from "../doc/geometry";
import type { Op } from "../doc/ops";
import { anchorSpace, anchorSpot, isPin, type PinElement, pinSpace, pinSpot } from "../doc/pin";
import type { CanvasDoc, PinAnchor } from "../doc/schema";
import { chatSizeStore, fitChatSize, type Size } from "./chatSize";
import { nearbyOf } from "./nearby";
import { PinChat } from "./PinChat";
import { PinComposer } from "./PinComposer";
import {
   DOT_ZOOM,
   type PinStatus,
   pinSize,
   pinStatus,
   replyCount,
   STACK_GAP,
   stackRanks,
} from "./pinState";

/** Gap to the board's edges for the side chat card. */
const EDGE = 12;
const COMPOSER_W = 340;
/** Room the composer needs below its top (it grows with its text). */
const COMPOSER_H = 220;

type Side = "right" | "left";

/** Which side of the pin at `tip` (screen px) a card `w` wide goes: right of it when it fits. */
const cardSide = (tip: Pt, w: number, room: Size): Side =>
   tip.x + 20 + w + EDGE <= room.w ? "right" : "left";

/**
 * Where the card of a pin at `tip` (screen px) goes: right of the pin, else left of it (or on
 * `side`); inside the board.
 */
function cardPlace(tip: Pt, w: number, h: number, room: Size, side = cardSide(tip, w, room)) {
   const left = side === "right" ? tip.x + 20 : tip.x - w - 12;
   return {
      left: Math.max(EDGE, Math.min(left, room.w - w - EDGE)),
      top: Math.max(EDGE, Math.min(tip.y - 24, room.h - h - EDGE)),
   };
}

/**
 * What the side chats read of the document: the pins, where they are, and the draft's place. A pin
 * in the open subcanvas is at its place inside (drawn in its window); one in a closed subcanvas, on
 * its card.
 */
type PinView = {
   pins: PinElement[];
   /** Each pin's tip, canvas px (`pinSpot`). */
   tips: Pt[];
   /** Whether each pin is in the open subcanvas (drawn in its window). */
   inside: boolean[];
   draftTip: Pt | null;
   draftInside: boolean;
   /** What the draft takes as context. */
   nearIds: string[];
};

const samePt = (a: Pt | null, b: Pt | null) =>
   a === b || (!!a && !!b && a.x === b.x && a.y === b.y);

const samePinView = (a: PinView, b: PinView) =>
   sameItems(a.pins, b.pins) &&
   a.tips.length === b.tips.length &&
   a.tips.every((t, i) => samePt(t, b.tips[i]!)) &&
   sameItems(a.inside, b.inside) &&
   samePt(a.draftTip, b.draftTip) &&
   a.draftInside === b.draftInside &&
   sameItems(a.nearIds, b.nearIds);

function pinView(
   doc: CanvasDoc,
   side: SideOpen | null,
   sizes: Board["sizes"],
   open: string | null,
): PinView {
   const pins = doc.elements.filter(isPin);
   const folded = foldedMembers(doc);
   const draft = side?.kind === "draft" ? side : null;
   const draftSpace = draft ? anchorSpace(doc, draft.anchor, draft.in, folded) : null;
   return {
      pins,
      tips: pins.map((p) => pinSpot(doc, p, sizes, open)),
      inside: pins.map((p) => open !== null && pinSpace(doc, p, folded) === open),
      draftTip: draft ? anchorSpot(doc, draft.anchor, sizes, draftSpace) : null,
      draftInside: open !== null && draftSpace === open,
      nearIds: draft ? nearbyOf(doc, draft.anchor, sizes, draft.in).map((i) => i.el.id) : [],
   };
}

/**
 * The side chats over the board, in screen space: each pin (its Thread's title, state and unread
 * replies; only a dot when zoomed far out; resolved ones only with "Show resolved"), the composer of a
 * new side chat (⌘ + double-click, the side chat tool C: a click or an area, "Side chat here") and the open pin's chat. A pin on
 * an element follows it. Must render inside `BoardView`. `state`, `inert`: the Session's chat log.
 */
export const SideChats = memo(function SideChats({
   api,
   state,
   inert,
}: {
   api: SessionApi;
   state: ThreadState;
   inert: boolean;
}) {
   const board = useBoard();
   const side = useUi(board.ui, (s) => s.side);
   const showResolved = useUi(board.ui, (s) => s.showResolved);
   // Re-measured sizes move pins on texts.
   const measureTick = useUi(board.ui, (s) => s.measureTick);
   const [tx, ty, zoom] = useViewportStore((s) => s.transform);
   const width = useViewportStore((s) => s.width);
   const height = useViewportStore((s) => s.height);
   const room = { w: width, h: height };
   const screen = (p: Pt): Pt => ({ x: p.x * zoom + tx, y: p.y * zoom + ty });
   // The open subcanvas: its pins are drawn in its window, with its view (`Board.subView`).
   const open = useUi(board.ui, (s) => s.openFrame);
   const subView = useSyncExternalStore(board.subView.subscribe, board.subView.get);
   const sub = open && subView?.frame === open ? subView.transform : null;
   const subZoom = sub?.[2] ?? 1;
   /** A canvas point in the open subcanvas, in screen px from its window's top left. */
   const inWindow = (p: Pt): Pt =>
      sub ? { x: p.x * subZoom + sub[0], y: p.y * subZoom + sub[1] } : p;
   /** A canvas point in screen px from the board's top left; `inside`: in the open subcanvas. */
   const onScreen = (p: Pt, inside: boolean): Pt => {
      if (!inside) return screen(p);
      const w = inWindow(p);
      return { x: w.x + SUBCANVAS_INSET.x, y: w.y + SUBCANVAS_INSET.top };
   };

   // Only the pins and their places: a change elsewhere on the board does not render the side chats.
   const { pins, tips, inside, draftTip, draftInside, nearIds } = useDocSelect(
      board,
      // biome-ignore lint/correctness/useExhaustiveDependencies: `measureTick`: `board.sizes` changed
      useCallback(
         (doc: CanvasDoc) => pinView(doc, side, board.sizes, open),
         [board, side, open, measureTick],
      ),
      samePinView,
   );
   const infos = useMemo(
      () => new Map(state.threadList.map((t) => [t.id, t] as const)),
      [state.threadList],
   );
   const settled = state.loaded && !inert;

   // The pin title follows its Thread's title (not an undo step).
   useEffect(() => {
      if (!settled) return;
      const ops: Op[] = [];
      for (const p of pins) {
         const title = infos.get(p.threadId)?.title;
         if (title && title !== p.title) ops.push({ op: "update", id: p.id, patch: { title } });
      }
      if (ops.length) board.apply(ops, { undoable: false });
   }, [settled, pins, infos, board]);

   // Unread: replies that came while the pin's chat was closed (not those the log load brings).
   const openPin = side?.kind === "pin" ? pins.find((p) => p.id === side.id) : undefined;
   // The first settled pass counts every Thread the load brought as seen (the board can mount after
   // the log loaded); a Thread that starts later starts at 0.
   const seen = useRef(new Map<string, number>());
   const primed = useRef(false);
   useEffect(() => {
      for (const [id, t] of Object.entries(state.threads)) {
         if (!settled || !primed.current || openPin?.threadId === id)
            seen.current.set(id, replyCount(t));
         else if (!seen.current.has(id)) seen.current.set(id, 0);
      }
      if (settled) primed.current = true;
   }, [state.threads, settled, openPin]);

   // The open pin went away (undo, deleted, resolved and hidden): close its chat.
   const openInfo = openPin && infos.get(openPin.threadId);
   const hideOpen = !!openInfo?.resolved && !showResolved;
   useEffect(() => {
      if (side?.kind === "pin" && (!openPin || hideOpen)) board.closeSide();
   }, [side, openPin, hideOpen, board]);

   // A press outside the card and the pins closes the card (the task panel closes on its own terms).
   useEffect(() => {
      if (!side || side.kind === "task") return;
      const down = (e: PointerEvent) => {
         const t = e.target as Element;
         if (
            t.closest?.(
               "[data-side-card], [data-pin], [data-radix-popper-content-wrapper], [role=dialog], [data-selection-comment]",
            )
         )
            return;
         board.closeSide();
      };
      window.addEventListener("pointerdown", down, true);
      return () => window.removeEventListener("pointerdown", down, true);
   }, [side, board]);

   const unreadOf = (threadId: string) => {
      const n = replyCount(threadState(state, threadId));
      return Math.max(0, n - (seen.current.get(threadId) ?? n));
   };
   // The Finder shows unread and resolved side chats too.
   const unread: Record<string, number> = {};
   for (const p of pins) {
      const n = openPin?.id === p.id ? 0 : unreadOf(p.threadId);
      if (n) unread[p.id] = n;
   }
   const resolvedIds = pins.filter((p) => infos.get(p.threadId)?.resolved).map((p) => p.id);
   const marks = JSON.stringify([unread, resolvedIds]);
   useEffect(() => {
      const [u, r] = JSON.parse(marks) as [Record<string, number>, string[]];
      board.ui.set({ unread: u, resolved: r });
   }, [marks, board]);

   const anchor: PinAnchor | null =
      side?.kind === "draft" ? side.anchor : (openPin?.anchor ?? null);
   const openIndex = openPin ? pins.indexOf(openPin) : -1;
   const openTip = openPin ? tips[openIndex]! : null;
   const openInside = openPin ? inside[openIndex]! : false;
   const anchorInside = side?.kind === "draft" ? draftInside : openInside;

   // Pins at one spot (on a subcanvas card, or on one element) stack down into a list.
   const shown = pins.map((p) => {
      const info = infos.get(p.threadId);
      return !(info?.resolved && !showResolved && openPin?.id !== p.id);
   });
   const ranks = stackRanks(
      pins.map((_, i) => `${inside[i]}:${tips[i]!.x},${tips[i]!.y}`),
      shown,
   );
   /** How far down a pin of rank `r` sits in its stack, screen px, at zoom `z`. */
   const stackDown = (r: number, z: number) =>
      r * (z < DOT_ZOOM ? 10 + STACK_GAP : pinSize(z) + STACK_GAP);
   const down = (p: Pt, r: number, z: number): Pt => ({ x: p.x, y: p.y + stackDown(r, z) });

   /**
    * The pins of one layer: the board's (`inLayer` false), or those in the open subcanvas, drawn in
    * its window. `at` maps a canvas point to the layer; `z` is its zoom.
    */
   const pinLayer = (inLayer: boolean, at: (p: Pt) => Pt, z: number) => (
      <>
         {anchor && "area" in anchor && anchorInside === inLayer && (
            <div
               aria-hidden
               className="absolute rounded-md border-[1.5px] border-dashed border-amber-400/70 bg-amber-400/5"
               style={{
                  left: at(anchor.area).x,
                  top: at(anchor.area).y,
                  width: anchor.area.w * z,
                  height: anchor.area.h * z,
               }}
            />
         )}
         {pins.map((p, i) => {
            if (inside[i] !== inLayer || !shown[i]) return null;
            const info = infos.get(p.threadId);
            const open = openPin?.id === p.id;
            return (
               <PinMarker
                  key={p.id}
                  id={p.id}
                  tip={down(at(tips[i]!), ranks[i]!, z)}
                  zoom={z}
                  dotOnly={z < DOT_ZOOM}
                  title={info?.title ?? p.title}
                  status={
                     state.mainThreadId ? pinStatus(threadState(state, p.threadId), info) : "idle"
                  }
                  unread={unread[p.id] ?? 0}
                  open={open}
                  onClick={() => (open ? board.closeSide() : board.openPin(p.id))}
               />
            );
         })}
         {side?.kind === "draft" && draftTip && draftInside === inLayer && (
            <PinMarker
               tip={at(draftTip)}
               zoom={z}
               dotOnly={false}
               title=""
               status="idle"
               unread={0}
               open
               onClick={board.closeSide}
            />
         )}
      </>
   );

   // Three layers: pins under the Master Chat; the open subcanvas's pins over its window (clipped to
   // it); the open card above the Master Chat (and above the Finder).
   return (
      <>
         <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
            <NearbyStyle ids={nearIds} />
            {pinLayer(false, screen, zoom)}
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
               {pinLayer(true, inWindow, subZoom)}
            </div>
         )}
         <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
            {side?.kind === "draft" && draftTip && (
               <div
                  data-side-card
                  className="pointer-events-auto absolute"
                  style={{
                     ...cardPlace(onScreen(draftTip, draftInside), COMPOSER_W, COMPOSER_H, room),
                     width: COMPOSER_W,
                  }}
               >
                  <PinComposer
                     key={JSON.stringify(side.anchor)}
                     api={api}
                     main={state}
                     anchor={side.anchor}
                     space={side.in ?? null}
                     onClose={board.closeSide}
                  />
               </div>
            )}
            {openPin && openTip && !hideOpen && (
               <ChatCard
                  key={openPin.id}
                  tip={down(
                     onScreen(openTip, openInside),
                     ranks[openIndex]!,
                     openInside ? subZoom : zoom,
                  )}
                  room={room}
               >
                  <PinChat
                     key={openPin.id}
                     api={api}
                     main={state}
                     inert={inert}
                     pin={openPin}
                     info={openInfo}
                     onClose={board.closeSide}
                  />
               </ChatCard>
            )}
         </div>
      </>
   );
});

/** A card edge or corner that resizes it: `out` is the edge away from the pin. */
type Dir = "n" | "s" | "out" | "n-out" | "s-out";

/** Where a card is, relative to its pin's tip (screen px). */
type Offset = { dx: number; dy: number };

/**
 * The open side chat's card beside the pin at `tip` (screen px), resized from its top, bottom and
 * the edge away from the pin. The size is kept for all side chats (`chatSizeStore`). Once resized,
 * the card keeps its place next to the pin (so the edge under the pointer follows it) until it closes.
 * Key it by the pin.
 */
function ChatCard({ tip, room, children }: { tip: Pt; room: Size; children: ReactNode }) {
   const stored = useStoredValue(chatSizeStore);
   const [live, setLive] = useState<Size | null>(null);
   const [held, setHeld] = useState<{ offset: Offset; side: Side } | null>(null);
   const start = useRef<{ size: Size; offset: Offset; side: Side; dir: Dir } | null>(null);
   const liveRef = useRef(live);
   const size = fitChatSize(live ?? stored, room, EDGE);
   const side = held?.side ?? cardSide(tip, size.w, room);
   const place = held
      ? {
           left: Math.max(EDGE, Math.min(tip.x + held.offset.dx, room.w - size.w - EDGE)),
           top: Math.max(EDGE, Math.min(tip.y + held.offset.dy, room.h - size.h - EDGE)),
        }
      : cardPlace(tip, size.w, size.h, room, side);
   const onDrag = useDragDelta({
      cursor: "default",
      onDelta: (dx, dy) => {
         const g = start.current;
         if (!g) return;
         const out = g.dir === "out" || g.dir.endsWith("-out");
         const top = g.dir.startsWith("n");
         const bottom = g.dir.startsWith("s");
         const grow = g.side === "right" ? dx : -dx;
         const next = fitChatSize(
            {
               w: out ? g.size.w + grow : g.size.w,
               h: top ? g.size.h - dy : bottom ? g.size.h + dy : g.size.h,
            },
            room,
            EDGE,
         );
         // The edge across from the dragged one stays where it was.
         setHeld({
            side: g.side,
            offset: {
               dx: g.side === "left" ? g.offset.dx + g.size.w - next.w : g.offset.dx,
               dy: top ? g.offset.dy + g.size.h - next.h : g.offset.dy,
            },
         });
         liveRef.current = next;
         setLive(next);
      },
      onEnd: () => {
         const l = liveRef.current;
         start.current = liveRef.current = null;
         setLive(null);
         if (l) void chatSizeStore.set(l);
      },
   });
   const cursorOf = (dir: Dir) => {
      if (dir === "n" || dir === "s") return "ns-resize";
      if (dir === "out") return "ew-resize";
      // The top corner on the right, or the bottom one on the left: a / diagonal.
      return (dir === "n-out") === (side === "right") ? "nesw-resize" : "nwse-resize";
   };
   const begin = (dir: Dir, e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const offset = { dx: place.left - tip.x, dy: place.top - tip.y };
      start.current = { size, offset, side, dir };
      setHeld({ offset, side });
      onDrag(e);
      // `useDragDelta` set its own cursor: the one for this edge wins until release.
      document.body.style.cursor = cursorOf(dir);
   };
   const outX = side === "right" ? "-right-1" : "-left-1";
   const handles: [Dir, string][] = [
      ["n", "inset-x-3 -top-1 h-2"],
      ["s", "inset-x-3 -bottom-1 h-2"],
      ["out", `inset-y-3 ${outX} w-2`],
      ["n-out", `${outX} -top-1 size-4`],
      ["s-out", `${outX} -bottom-1 size-4`],
   ];
   return (
      <div
         data-side-card
         className="pointer-events-auto absolute"
         style={{ ...place, width: size.w, height: size.h }}
      >
         {children}
         {handles.map(([dir, cls]) => (
            <div
               key={dir}
               aria-hidden
               className={`absolute z-20 touch-none ${cls}`}
               style={{ cursor: cursorOf(dir) }}
               onPointerDown={(e) => begin(dir, e)}
            />
         ))}
      </div>
   );
}

/** Outlines what a new side chat takes as context. */
function NearbyStyle({ ids }: { ids: readonly string[] }) {
   if (!ids.length) return null;
   const nodes = ids
      .map((id) => `.harness-canvas .react-flow__node[data-id="${CSS.escape(id)}"]`)
      .join(",");
   return (
      <style>{`${nodes}{outline:2px solid color-mix(in oklab, #fbbf24 55%, transparent);outline-offset:4px;border-radius:4px}`}</style>
   );
}

const STATUS_TEXT: Partial<Record<PinStatus, string>> = {
   working: "working",
   waiting: "needs your OK",
   resolved: "resolved",
};

/**
 * One pin: an amber marker whose tip (bottom left) is at `tip` (screen px), and beside it, while
 * closed, its title, state and unread count. Only a dot when `dotOnly`.
 */
function PinMarker({
   id,
   tip,
   zoom,
   dotOnly,
   title,
   status,
   unread,
   open,
   onClick,
}: {
   /** The pin's element id (none for a draft): the Finder's highlight finds it by it. */
   id?: string;
   tip: Pt;
   zoom: number;
   dotOnly: boolean;
   title: string;
   status: PinStatus;
   unread: number;
   open: boolean;
   onClick: () => void;
}) {
   const label = `Side chat${title ? `: ${title}` : ""}${STATUS_TEXT[status] ? `, ${STATUS_TEXT[status]}` : ""}${unread ? `, ${unread} unread` : ""}`;
   const resolved = status === "resolved";
   if (dotOnly)
      return (
         <button
            type="button"
            data-pin
            data-pin-id={id}
            aria-label={label}
            className={cn(
               "pointer-events-auto absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-400",
               resolved && "opacity-40",
               unread > 0 && "ring-2 ring-primary",
            )}
            style={{ left: tip.x, top: tip.y }}
            onClick={onClick}
         />
      );
   const size = pinSize(zoom);
   return (
      <div
         className={cn("absolute flex items-start gap-1.5", resolved && "opacity-45")}
         style={{ left: tip.x, top: tip.y - size }}
      >
         <button
            type="button"
            data-pin
            data-pin-id={id}
            aria-label={label}
            aria-expanded={open}
            className={cn(
               "pointer-events-auto shrink-0 rounded-[50%_50%_50%_4px] bg-amber-400 shadow-md transition-transform hover:scale-110",
               status === "working" && "animate-pulse",
               status === "waiting" && "ring-2 ring-amber-600",
               resolved && "bg-muted-foreground",
               open && "ring-2 ring-[var(--cv-sel)]",
            )}
            style={{ width: size, height: size }}
            onClick={onClick}
         />
         {!open && title && (
            <button
               type="button"
               data-pin
               tabIndex={-1}
               className="pointer-events-auto flex max-w-56 items-center gap-1.5 rounded-full border bg-card py-0.5 pr-1 pl-2.5 text-[11px] text-card-foreground shadow-sm hover:bg-accent"
               style={{ marginTop: Math.max(0, size / 2 - 10) }}
               onClick={onClick}
            >
               <span className="truncate">{title}</span>
               {STATUS_TEXT[status] && (
                  <span className="shrink-0 text-muted-foreground">· {STATUS_TEXT[status]}</span>
               )}
               {unread > 0 ? (
                  <span className="min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 font-medium text-primary-foreground tabular-nums">
                     {unread}
                  </span>
               ) : (
                  <span className="w-1" />
               )}
            </button>
         )}
      </div>
   );
}

/**
 * "Show resolved" / "Hide resolved", while some side chats are resolved. Hidden while the Finder is
 * open (it lists them). `BoardView` puts it in the column above the zoom bar, over the minimap.
 */
export const ResolvedToggle = memo(function ResolvedToggle({ board }: { board: Board }) {
   const has = useUi(board.ui, (s) => s.resolved.length > 0);
   const finderOpen = useUi(board.ui, (s) => s.finder);
   const showResolved = useUi(board.ui, (s) => s.showResolved);
   if (!has || finderOpen) return null;
   return (
      <Button
         variant="outline"
         size="sm"
         aria-pressed={showResolved}
         className="pointer-events-auto h-7 shrink-0 rounded-full bg-card px-3 text-xs shadow-overlay"
         onClick={() => board.ui.set({ showResolved: !showResolved })}
      >
         {showResolved ? "Hide resolved" : "Show resolved"}
      </Button>
   );
});
