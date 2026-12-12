import { useStoredValue } from "@harness/api";
import { useNow } from "@harness/frontend-kit/lib";
import {
   Button,
   cn,
   noAutocorrect,
   ScrollArea,
   ToggleGroup,
   ToggleGroupItem,
   Tooltip,
} from "@harness/ui";
import { useReactFlow, useViewportStore } from "@xyflow/react";
import {
   ArrowUpRight,
   Braces,
   Circle,
   CircleCheck,
   File,
   FileCode,
   FileDiff,
   FileText,
   Frame,
   Image,
   Link2,
   MessageCircle,
   Search,
   Shapes,
   Square,
   SquareTerminal,
   Type,
} from "lucide-react";
import {
   type KeyboardEvent,
   memo,
   type RefObject,
   useCallback,
   useEffect,
   useMemo,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import type { Board } from "../board/board";
import { setBoardOptions } from "../board/boardOptions";
import { cameraFor } from "../board/camera";
import { PANEL } from "../board/chrome";
import { isFinderKey } from "../board/keys";
import { useUi } from "../board/uiState";
import { sameItems, useDocSelect } from "../board/useDocSelect";
import { chatLayoutStore, frameOf, freeArea } from "../chat/layout";
import { foldedInto } from "../doc/frames";
import { pinSpace } from "../doc/pin";
import type { CanvasDoc, CanvasElement } from "../doc/schema";
import {
   FINDER_FILTERS,
   type FinderFilter,
   finderBox,
   finderHits,
   finderList,
   finderStore,
   finderTitle,
   type NoteText,
   shortAge,
} from "./search";

const ICON: Record<CanvasElement["type"], typeof Square> = {
   rect: Square,
   ellipse: Circle,
   text: Type,
   arrow: ArrowUpRight,
   note: FileText,
   html: FileCode,
   diff: FileDiff,
   terminal: SquareTerminal,
   image: Image,
   file: File,
   link: Link2,
   brace: Braces,
   icon: Shapes,
   frame: Frame,
   task: CircleCheck,
   pin: MessageCircle,
};

/** The highlight of search matches on the board. */
const MATCH = "#eab308";
/** Room (screen px) around the element a row click zooms to. */
const GO_PAD = 120;

/** The Finder's button, next to the zoom bar: a dot while side chats have unread replies. */
export const FinderButton = memo(function FinderButton({ board }: { board: Board }) {
   const open = useUi(board.ui, (s) => s.finder);
   const unread = useUi(board.ui, (s) => Object.keys(s.unread).length > 0);
   return (
      <div className={cn(PANEL, "p-1")}>
         <Tooltip content="Find on the board" shortcut={["⌘", "F"]}>
            <Button
               variant="ghost"
               size="sm"
               aria-label={`Find on the board${unread ? ", unread side chats" : ""}`}
               aria-expanded={open}
               className={cn(
                  "relative size-8 rounded-md px-0 text-muted-foreground [&_svg]:size-4",
                  open && "bg-accent text-foreground",
               )}
               onClick={() => board.ui.set({ finder: !open })}
            >
               <Search />
               {unread && (
                  <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary ring-2 ring-card" />
               )}
            </Button>
         </Tooltip>
      </div>
   );
});

/**
 * The Finder: a small floating panel above the zoom bar that lists the board's elements (side chats
 * too), newest first, with a search and the filters All, Chats and Elements. A search highlights its
 * matches on the board while the panel is open. A row click pans and zooms to the element; on a pin it
 * also opens the side chat. ⌘F opens it with the focus in the search, Escape closes it. Open and the
 * filter are kept per Session. Must render inside `BoardView`'s React Flow provider.
 */
export const Finder = memo(function Finder({
   board,
   sessionId,
}: {
   board: Board;
   sessionId: string;
}) {
   const open = useUi(board.ui, (s) => s.finder);
   const store = useMemo(() => finderStore(sessionId), [sessionId]);
   const { filter } = useStoredValue(store);
   const [query, setQuery] = useState("");
   const input = useRef<HTMLInputElement>(null);
   const [focusTick, setFocusTick] = useState(0);

   // Opened by its button: the search takes the focus too (not when it was open at the start).
   const wasOpen = useRef(open);
   useEffect(() => {
      if (open && !wasOpen.current) setFocusTick((t) => t + 1);
      wasOpen.current = open;
   }, [open]);

   // Kept per Session (`BoardView` starts the board with it).
   useEffect(() => {
      if (store.get().open !== open) store.set({ ...store.get(), open });
   }, [open, store]);

   // ⌘F: open (or focus) it with the search selected.
   useEffect(() => {
      const onKey = (e: globalThis.KeyboardEvent) => {
         if (!isFinderKey(e)) return;
         e.preventDefault();
         e.stopPropagation();
         board.ui.set({ finder: true });
         setFocusTick((t) => t + 1);
      };
      window.addEventListener("keydown", onKey, true);
      return () => window.removeEventListener("keydown", onKey, true);
   }, [board]);
   useEffect(() => {
      if (!focusTick) return;
      input.current?.focus();
      input.current?.select();
   }, [focusTick]);
   const close = () => board.ui.set({ finder: false });

   return (
      <>
         {open && <FinderHighlight board={board} query={query} />}
         {open && (
            <FinderPanel
               board={board}
               sessionId={sessionId}
               filter={filter}
               setFilter={(f) => store.set({ ...store.get(), filter: f })}
               query={query}
               setQuery={setQuery}
               input={input}
               onClose={close}
            />
         )}
      </>
   );
});

/** The same rows as far as the list shows them (a moved element is the same row). */
function sameRows(a: CanvasElement[], b: CanvasElement[], noteText: NoteText) {
   return (
      a.length === b.length &&
      a.every((x, i) => {
         const y = b[i]!;
         return (
            x === y ||
            (x.id === y.id &&
               x.type === y.type &&
               x.createdAt === y.createdAt &&
               finderTitle(x, noteText) === finderTitle(y, noteText))
         );
      })
   );
}

function FinderPanel({
   board,
   sessionId,
   filter,
   setFilter,
   query,
   setQuery,
   input,
   onClose,
}: {
   board: Board;
   sessionId: string;
   filter: FinderFilter;
   setFilter: (f: FinderFilter) => void;
   query: string;
   setQuery: (q: string) => void;
   input: RefObject<HTMLInputElement | null>;
   onClose: () => void;
}) {
   const noteText = useNoteText(board);
   // Rows are kept while only places change: a drag on the board does not render the list.
   const rows = useDocSelect(
      board,
      useCallback(
         (doc: CanvasDoc) => finderList(doc, filter, query, noteText),
         [filter, query, noteText],
      ),
      (a, b) => sameRows(a, b, noteText),
   );
   const unread = useUi(board.ui, (s) => s.unread);
   const resolvedList = useUi(board.ui, (s) => s.resolved);
   const resolved = useMemo(() => new Set(resolvedList), [resolvedList]);
   const now = useNow();
   const rf = useReactFlow();
   const width = useViewportStore((s) => s.width);
   const height = useViewportStore((s) => s.height);

   const go = (row: CanvasElement) => {
      // The element now (a row may be older than its last move).
      const el = board.find(row.id) ?? row;
      // A member of a subcanvas: shown in it (opened, or already open).
      const card = el.type === "pin" ? undefined : foldedInto(board.doc(), el);
      if (card) {
         if (board.ui.get().openFrame === card.id) board.reveal([el.id]);
         else board.openFrame(card.id, [el.id]);
         return board.select([el.id]);
      }
      // A side chat in a subcanvas: shown in it, next to what it is pinned to.
      const space = el.type === "pin" ? pinSpace(board.doc(), el) : null;
      if (el.type === "pin" && space) {
         const focus = "element" in el.anchor ? [el.anchor.element] : [];
         if (board.ui.get().openFrame === space) board.reveal(focus);
         else board.openFrame(space, focus);
         board.select([]);
         if (resolved.has(el.id)) setBoardOptions({ showResolved: true });
         return board.openPin(el.id);
      }
      // On the board: an open subcanvas closes first.
      board.closeFrame();
      // In the part of the board the Master Chat leaves free.
      const room = { w: width, h: height };
      const chat = chatLayoutStore(sessionId).get();
      const cam = cameraFor(
         [finderBox(board.doc(), el, board.sizes)],
         freeArea(room, chat.minimized ? null : frameOf(chat, room)),
         { pad: GO_PAD, maxZoom: Math.max(1, rf.getViewport().zoom) },
      );
      if (cam) void rf.setViewport(cam, { duration: 300 });
      if (el.type !== "pin") return board.select([el.id]);
      board.select([]);
      // A resolved chat shows only with "Show resolved".
      if (resolved.has(el.id)) setBoardOptions({ showResolved: true });
      board.openPin(el.id);
   };

   const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      // Keys go to the board again.
      (document.activeElement as HTMLElement | null)?.blur();
   };

   return (
      <section
         aria-label="Finder"
         // Placed by `BoardView`, above the minimap: it gets smaller when the room is short.
         className={cn(PANEL, "flex max-h-[22rem] min-h-0 w-72 flex-col gap-2 p-2")}
         onKeyDown={onKeyDown}
      >
         <div className="flex h-8 shrink-0 items-center gap-2 rounded-lg bg-muted px-2 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
            <Search className="size-3.5 shrink-0" />
            <input
               ref={input}
               {...noAutocorrect}
               type="search"
               aria-label="Search the board"
               placeholder="Search"
               value={query}
               className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
               onChange={(e) => setQuery(e.target.value)}
               onKeyDown={(e) => {
                  if (e.key === "Enter" && rows[0]) {
                     e.preventDefault();
                     go(rows[0]);
                  }
               }}
            />
         </div>
         <div className="flex shrink-0 items-center gap-2">
            <ToggleGroup
               type="single"
               aria-label="Show"
               className="h-7"
               value={filter}
               onValueChange={(v) => {
                  if (v) setFilter(v as FinderFilter);
               }}
            >
               {FINDER_FILTERS.map((f) => (
                  <ToggleGroupItem key={f.id} value={f.id} className="px-2.5">
                     {f.label}
                  </ToggleGroupItem>
               ))}
            </ToggleGroup>
            <span className="ml-auto text-[11px] text-muted-foreground">Newest</span>
         </div>
         {rows.length ? (
            <ScrollArea className="min-h-0">
               <ul className="flex flex-col">
                  {rows.map((el) => {
                     const Icon = ICON[el.type];
                     const isResolved = resolved.has(el.id);
                     const count = unread[el.id] ?? 0;
                     return (
                        <li key={el.id}>
                           <button
                              type="button"
                              className={cn(
                                 "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                                 isResolved && "text-muted-foreground",
                              )}
                              onClick={() => go(el)}
                           >
                              <Icon
                                 className={cn(
                                    "size-3.5 shrink-0",
                                    el.type === "pin" && !isResolved
                                       ? "text-amber-500"
                                       : "text-muted-foreground",
                                 )}
                              />
                              <span className="min-w-0 flex-1 truncate">
                                 {finderTitle(el, noteText)}
                              </span>
                              {count > 0 && (
                                 <span
                                    role="img"
                                    aria-label={`${count} unread`}
                                    className="min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 font-medium text-primary-foreground tabular-nums"
                                 >
                                    {count}
                                 </span>
                              )}
                              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                                 {isResolved ? "resolved" : shortAge(el.createdAt, now)}
                              </span>
                           </button>
                        </li>
                     );
                  })}
               </ul>
            </ScrollArea>
         ) : (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
               {query.trim()
                  ? "No matches"
                  : filter === "chats"
                    ? "No side chats yet"
                    : "The board is empty"}
            </p>
         )}
      </section>
   );
}

const notePaths = (doc: CanvasDoc) =>
   doc.elements.flatMap((e) => (e.type === "note" ? [e.path] : []));

/**
 * Notes' text for the search, a new function whenever a note changed (so lists compute again). Reads
 * the board's notes that are not read yet.
 */
function useNoteText(board: Board): NoteText {
   const notes = board.store.notes;
   const paths = useDocSelect(board, notePaths, sameItems);
   useEffect(() => {
      void notes.load(paths);
   }, [notes, paths]);
   const tick = useSyncExternalStore(notes.subscribe, notes.version);
   // biome-ignore lint/correctness/useExhaustiveDependencies: a new function per change of the notes
   return useMemo(() => (path: string) => notes.text(path), [notes, tick]);
}

/** Highlights the elements and pins the search matches. */
function FinderHighlight({ board, query }: { board: Board; query: string }) {
   const noteText = useNoteText(board);
   const hits = useDocSelect(
      board,
      useCallback((doc: CanvasDoc) => finderHits(doc, query, noteText), [query, noteText]),
      sameItems,
   );
   if (!hits.length) return null;
   const ids = hits.map((id) => `[data-id="${CSS.escape(id)}"]`);
   const nodes = ids.map((s) => `.harness-canvas .react-flow__node${s}`).join(",");
   const edges = ids.map((s) => `.harness-canvas .react-flow__edge${s}`).join(",");
   const pins = hits.map((id) => `[data-pin-id="${CSS.escape(id)}"]`).join(",");
   return (
      <style>{`${nodes}{outline:2px solid ${MATCH};outline-offset:4px;border-radius:4px}${edges}{filter:drop-shadow(0 0 3px ${MATCH})}${pins}{box-shadow:0 0 0 3px ${MATCH}}`}</style>
   );
}
