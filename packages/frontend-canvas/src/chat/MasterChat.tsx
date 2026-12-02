import { type PromptContext, type SessionApi, useStoredValue } from "@harness/api";
import {
   ArchivedNotice,
   FileRefProvider,
   PromptBox,
   type PromptBoxHandle,
   PrRefProvider,
   ScrollUnder,
   TranscriptList,
   type TranscriptSlots,
   useChatLog,
   useThreadRows,
   waitsForUser,
} from "@harness/frontend-kit";
import { Button, cn, Tooltip, useDragDelta } from "@harness/ui";
import { useReactFlow } from "@xyflow/react";
import { Minus, Shapes } from "lucide-react";
import {
   type PointerEvent as ReactPointerEvent,
   useCallback,
   useEffect,
   useLayoutEffect,
   useMemo,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import { changedIds } from "../doc/changes";
import { boxOf } from "../doc/schema";
import { useBoard } from "../view/board";
import { FIT_MAX_ZOOM } from "../view/chrome";
import { useUi } from "../view/uiState";
import {
   type ChatLayout,
   chatLayoutStore,
   type Frame,
   fitSize,
   frameOf,
   MARGIN,
   type Room,
   type Spot,
   snapSpot,
} from "./layout";
import { type Receipt, receiptsOf } from "./receipts";
import { canvasReducer } from "./reducer";
import {
   type Area,
   elementName,
   selectedElements,
   selectionAttachment,
   selectionLabel,
} from "./selection";

type Status = "working" | "waiting" | "idle";

const STATUS: Record<Status, { text: string; dot: string }> = {
   working: { text: "Working", dot: "animate-pulse bg-sky-500" },
   waiting: { text: "Needs your OK", dot: "bg-amber-500" },
   idle: { text: "Idle", dot: "bg-muted-foreground/50" },
};

/** The card's own look: a darker card than the app's in dark mode; `--background` feeds the fade under the list. */
const SURFACE =
   "border bg-background text-foreground shadow-overlay [--background:var(--card)] dark:[--background:oklch(0.18_0_0)]";

type Dir = "n" | "e" | "w" | "ne" | "nw";
/** The edges that resize the card at each spot: those facing away from where it is pinned. */
const HANDLES: Record<Spot, Dir[]> = {
   left: ["n", "e", "ne"],
   center: ["n", "e", "w", "ne", "nw"],
   right: ["w"],
};
const HANDLE_CLASS: Record<Dir, string> = {
   n: "inset-x-3 -top-1 h-2",
   e: "inset-y-3 -right-1 w-2",
   w: "inset-y-3 -left-1 w-2",
   ne: "-right-1 -top-1 size-4",
   nw: "-left-1 -top-1 size-4",
};
const CURSOR: Record<Dir, string> = {
   n: "ns-resize",
   e: "ew-resize",
   w: "ew-resize",
   ne: "nesw-resize",
   nw: "nwse-resize",
};
/** Under this many px a press on the header is a click, not a move. */
const MOVE_MIN = 4;
/** Room (screen px) around elements a receipt's Show zooms to. */
const SHOW_PAD = 80;

/**
 * The Master Chat: the Main Thread in a card that floats over the board in screen space (it does not
 * pan or zoom with it). Bottom left by default; moved by its header to bottom center or the right side,
 * resized from its free edges, minimized to a pill (⌘J). Its place, size and state are kept per Session.
 * The board's selection goes with each message as a chip; a Turn that changed the board gets a receipt.
 * Must render inside `BoardView` (it uses the board and React Flow). `onRightInset`: the width it takes
 * at the right side (0 elsewhere), so the board's own panels move aside.
 */
export function MasterChat(props: { api: SessionApi; onRightInset: (px: number) => void }) {
   return (
      <PrRefProvider api={props.api}>
         <FileRefProvider api={props.api}>
            <MasterChatBody {...props} />
         </FileRefProvider>
      </PrRefProvider>
   );
}

function MasterChatBody({
   api,
   onRightInset,
}: {
   api: SessionApi;
   onRightInset: (px: number) => void;
}) {
   const board = useBoard();
   // `inert`: a cached fold not confirmed whole yet can be behind the log (`useChatLog`).
   const { state, inert } = useChatLog(api, canvasReducer);
   const { rows, subagents } = useThreadRows(state.items);
   const layoutStore = useMemo(() => chatLayoutStore(api.sessionId), [api.sessionId]);
   const layout = useStoredValue(layoutStore);
   const update = useCallback(
      (patch: Partial<ChatLayout>) => layoutStore.set({ ...layoutStore.get(), ...patch }),
      [layoutStore],
   );

   // The board area the card lives in.
   const layer = useRef<HTMLDivElement>(null);
   const [room, setRoom] = useState<Room | null>(null);
   useLayoutEffect(() => {
      const el = layer.current;
      if (!el) return;
      const measure = () => setRoom({ w: el.clientWidth, h: el.clientHeight });
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
   }, []);

   const { turnId, items } = state;
   const waiting = useMemo(() => waitsForUser({ turnId, items }), [turnId, items]);
   const status: Status = waiting ? "waiting" : turnId !== null ? "working" : "idle";

   // Minimized, ⌘J, and a permission request opens it again.
   const minimized = layout.minimized;
   const prompt = useRef<PromptBoxHandle>(null);
   const focusOnOpen = useRef(false);
   const setMinimized = useCallback(
      (m: boolean) => {
         focusOnOpen.current = !m;
         update({ minimized: m });
      },
      [update],
   );
   useEffect(() => {
      if (minimized || !focusOnOpen.current) return;
      focusOnOpen.current = false;
      prompt.current?.focus();
   }, [minimized]);
   useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
         if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.code !== "KeyJ") return;
         e.preventDefault();
         e.stopPropagation();
         setMinimized(!layoutStore.get().minimized);
      };
      window.addEventListener("keydown", onKey, true);
      return () => window.removeEventListener("keydown", onKey, true);
   }, [layoutStore, setMinimized]);
   // A new request opens it; minimized again while it waits, it stays so.
   const asks = useMemo(
      () => items.filter((i) => i.type === "permission" && !i.resolved && !i.auto).length,
      [items],
   );
   const askedBefore = useRef(0);
   useEffect(() => {
      if (inert) return;
      if (asks > askedBefore.current && layoutStore.get().minimized) update({ minimized: false });
      askedBefore.current = asks;
   }, [asks, inert, layoutStore, update]);

   // Unread: agent messages that came while minimized (not those the log load brings).
   const agentCount = useMemo(() => items.filter((i) => i.type === "agent").length, [items]);
   const seen = useRef(agentCount);
   const settled = state.loaded && !inert;
   useEffect(() => {
      if (!minimized || !settled) seen.current = agentCount;
   }, [minimized, settled, agentCount]);
   const unread = minimized && settled ? Math.max(0, agentCount - seen.current) : 0;

   // Turn receipts: when a Turn of the Main Thread ends, its changes to the board.
   const receipts = receiptsOf(board.store);
   const receiptList = useSyncExternalStore(receipts.subscribe, receipts.get);
   const lastTurn = useRef(turnId);
   const lastRow = rows.at(-1)?.id;
   const mainThread = state.mainThreadId;
   useEffect(() => {
      const prev = lastTurn.current;
      lastTurn.current = turnId;
      if (prev === null || prev === turnId || inert || !mainThread || !lastRow) return;
      receipts.endTurn(mainThread, lastRow);
   }, [turnId, inert, mainThread, lastRow, receipts]);

   const rf = useReactFlow();
   /** The board area's size in screen px: the layer covers the board exactly. */
   const screen = useCallback(
      () => ({ width: layer.current?.clientWidth ?? 0, height: layer.current?.clientHeight ?? 0 }),
      [],
   );
   /** The part of the board on screen, in canvas px. */
   const visibleArea = useCallback((): Area => {
      const { width, height } = screen();
      const { x, y, zoom } = rf.getViewport();
      return { x: -x / zoom, y: -y / zoom, w: width / zoom, h: height / zoom };
   }, [rf, screen]);
   const show = useCallback(
      (r: Receipt) => {
         const els = selectedElements(board.doc(), changedIds(r.counts));
         if (!els.length) return;
         const boxes = els.map(boxOf);
         const x0 = Math.min(...boxes.map((b) => b.x));
         const y0 = Math.min(...boxes.map((b) => b.y));
         const x1 = Math.max(...boxes.map((b) => b.x + b.w));
         const y1 = Math.max(...boxes.map((b) => b.y + b.h));
         const { width, height } = screen();
         const zoom = Math.max(
            0.1,
            Math.min(
               FIT_MAX_ZOOM,
               (width - 2 * SHOW_PAD) / Math.max(1, x1 - x0),
               (height - 2 * SHOW_PAD) / Math.max(1, y1 - y0),
            ),
         );
         void rf.setViewport(
            {
               x: width / 2 - ((x0 + x1) / 2) * zoom,
               y: height / 2 - ((y0 + y1) / 2) * zoom,
               zoom,
            },
            { duration: 300 },
         );
         board.flash(els.map((e) => e.id));
      },
      [board, rf, screen],
   );
   const slots = useMemo<TranscriptSlots>(
      () => ({
         afterRow: (rowId) => {
            const mine = receiptList.filter((r) => r.anchor === rowId);
            return mine.map((r) => (
               <ReceiptRow
                  key={r.id}
                  receipt={r}
                  onShow={() => show(r)}
                  onUndo={() => receipts.undo(r.id)}
               />
            ));
         },
      }),
      [receiptList, show, receipts],
   );

   const context = useSelectionContext(visibleArea);

   // Move (header) and resize (free edges); the stored layout changes when the gesture ends.
   const [live, setLive] = useState<{ w: number; h: number } | null>(null);
   const [moving, setMoving] = useState<{ dx: number; dy: number; spot: Spot } | null>(null);
   const gesture = useRef<{ dir: Dir | null; frame: Frame } | null>(null);
   const liveRef = useRef(live);
   const movingRef = useRef(moving);
   const frame = room && frameOf({ ...layout, ...live }, room);
   const onDrag = useDragDelta({
      cursor: "grabbing",
      onDelta: (dx, dy) => {
         const g = gesture.current;
         if (!g || !room) return;
         if (g.dir === null) {
            if (!movingRef.current && Math.hypot(dx, dy) < MOVE_MIN) return;
            const spot = snapSpot(g.frame.left + g.frame.width / 2 + dx, room.w);
            movingRef.current = { dx, dy, spot };
            setMoving(movingRef.current);
            return;
         }
         // At the center the card grows on both sides.
         const k = layout.spot === "center" ? 2 : 1;
         let w = g.frame.width;
         let h = g.frame.height;
         if (g.dir.includes("e")) w += dx * k;
         if (g.dir.includes("w")) w -= dx * k;
         if (g.dir.includes("n")) h -= dy;
         liveRef.current = fitSize({ spot: layout.spot, w, h }, room);
         setLive(liveRef.current);
      },
      onEnd: () => {
         const size = liveRef.current;
         const move = movingRef.current;
         gesture.current = liveRef.current = movingRef.current = null;
         setLive(null);
         setMoving(null);
         if (move) update({ spot: move.spot });
         else if (size) update(layoutStore.get().spot === "right" ? { w: size.w } : size);
      },
   });
   const begin = (dir: Dir | null, e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0 || !frame) return;
      if (dir === null && (e.target as Element).closest("button")) return;
      gesture.current = { dir, frame };
      onDrag(e);
      // `useDragDelta` set its own cursor: the one for this edge wins until release.
      if (dir) document.body.style.cursor = CURSOR[dir];
   };

   // The board's panels on the right move aside while the card takes the right side.
   const rightInset = frame && !minimized && layout.spot === "right" ? frame.width + MARGIN : 0;
   useEffect(() => onRightInset(rightInset), [rightInset, onRightInset]);

   const dot = <span className={cn("size-2 shrink-0 rounded-full", STATUS[status].dot)} />;

   return (
      <div ref={layer} className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
         {frame && minimized && (
            <Tooltip content="Show chat" shortcut={["⌘", "J"]} side="top">
               <button
                  type="button"
                  aria-label={`Main Thread: ${STATUS[status].text}${unread ? `, ${unread} unread` : ""}`}
                  className={cn(
                     SURFACE,
                     "pointer-events-auto absolute flex h-9 items-center gap-2 rounded-full px-3.5 text-sm hover:bg-accent",
                  )}
                  style={{ left: MARGIN, bottom: MARGIN }}
                  onClick={() => setMinimized(false)}
               >
                  {dot}
                  <span className="font-medium">Main Thread</span>
                  <span className="text-xs text-muted-foreground">{STATUS[status].text}</span>
                  {unread > 0 && (
                     <span className="min-w-5 rounded-full bg-primary px-1.5 text-center text-[11px] leading-5 font-medium text-primary-foreground tabular-nums">
                        {unread}
                     </span>
                  )}
               </button>
            </Tooltip>
         )}
         {frame && room && !minimized && (
            <>
               {moving && (
                  <div
                     aria-hidden
                     className="absolute rounded-xl border-2 border-dashed border-primary/40"
                     style={frameStyle(frameOf({ ...layout, spot: moving.spot }, room))}
                  />
               )}
               <section
                  aria-label="Main Thread"
                  className={cn(SURFACE, "pointer-events-auto absolute flex flex-col rounded-xl")}
                  style={{
                     ...frameStyle(frame),
                     transform: moving ? `translate(${moving.dx}px, ${moving.dy}px)` : undefined,
                  }}
               >
                  <header
                     className="flex h-10 shrink-0 cursor-grab touch-none items-center gap-2 border-b pr-1.5 pl-3.5 select-none"
                     onPointerDown={(e) => begin(null, e)}
                  >
                     {dot}
                     <span className="text-sm font-medium">Main Thread</span>
                     <span className="truncate text-xs text-muted-foreground">
                        {STATUS[status].text}
                     </span>
                     <Tooltip content="Minimize" shortcut={["⌘", "J"]}>
                        <Button
                           variant="ghost"
                           size="icon"
                           aria-label="Minimize chat"
                           className="ml-auto size-7 text-muted-foreground [&_svg]:size-4"
                           onClick={() => setMinimized(true)}
                        >
                           <Minus />
                        </Button>
                     </Tooltip>
                  </header>
                  <div
                     className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-xl"
                     inert={inert}
                  >
                     <ScrollUnder
                        bottom={
                           state.archived ? (
                              <ArchivedNotice api={api} />
                           ) : (
                              <PromptBox ref={prompt} api={api} state={state} context={context} />
                           )
                        }
                     >
                        {(inset) => (
                           <TranscriptList
                              api={api}
                              state={state}
                              threadId={state.mainThreadId ?? ""}
                              side={false}
                              rows={rows}
                              subagents={subagents}
                              slots={slots}
                              // The canvas has no diff view yet.
                              onOpenDiff={noDiff}
                              empty={state.loaded ? "Ask about the board, or anything else." : null}
                              inset={inset}
                              columnClassName="px-5"
                           />
                        )}
                     </ScrollUnder>
                  </div>
                  {HANDLES[layout.spot].map((dir) => (
                     <div
                        key={dir}
                        aria-hidden
                        className={`absolute z-20 touch-none ${HANDLE_CLASS[dir]}`}
                        style={{ cursor: CURSOR[dir] }}
                        onPointerDown={(e) => begin(dir, e)}
                     />
                  ))}
               </section>
            </>
         )}
      </div>
   );
}

const noDiff = () => {};

const frameStyle = (f: Frame) => ({ left: f.left, top: f.top, width: f.width, height: f.height });

/**
 * The selection chip: while elements are selected, a removable chip whose Markdown file goes with
 * each message (built when the message is sent, so it has the board as it is then). Removed, it stays
 * away until the selection changes.
 */
function useSelectionContext(visibleArea: () => Area): PromptContext | undefined {
   const board = useBoard();
   // A new array on every change (`UiStore.select`), so the identity says whether it changed.
   const selection = useUi(board.ui, (s) => s.selection);
   const label = useSyncExternalStore(board.store.subscribe, () =>
      selectionLabel(selectedElements(board.doc(), selection)),
   );
   const [removed, setRemoved] = useState<readonly string[] | null>(null);
   return useMemo(() => {
      if (!label || removed === selection) return undefined;
      const els = () => selectedElements(board.doc(), board.ui.get().selection);
      return {
         label,
         detail: `${els()
            .map((e) => `${e.type}: ${elementName(e)}`)
            .join(
               "\n",
            )}\n\nSent with each message: ids, text, bounds, arrows and the visible area.`,
         get attachment() {
            return selectionAttachment(board.doc(), els(), visibleArea());
         },
         onRemove: () => setRemoved(selection),
      };
   }, [label, removed, selection, board, visibleArea]);
}

/** A Turn's changes to the board, under its last row: Show zooms to them, Undo takes them back. */
function ReceiptRow({
   receipt,
   onShow,
   onUndo,
}: {
   receipt: Receipt;
   onShow: () => void;
   onUndo: () => void;
}) {
   return (
      <div className="mt-3 flex items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-2.5 text-xs">
         <Shapes className="size-3.5 shrink-0 text-violet-500" />
         <span className={cn("min-w-0 flex-1 truncate", receipt.undone && "line-through")}>
            {receipt.label}
         </span>
         {receipt.undone ? (
            <span className="px-2 text-muted-foreground">Undone</span>
         ) : (
            <>
               <Button variant="ghost" size="sm" className="h-6 px-2" onClick={onShow}>
                  Show
               </Button>
               <Button variant="ghost" size="sm" className="h-6 px-2" onClick={onUndo}>
                  Undo
               </Button>
            </>
         )}
      </div>
   );
}
