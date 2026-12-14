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
import { MessageSquare, Search } from "lucide-react";
import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useState } from "react";
import type { Board } from "../board/board";
import { PANEL } from "../board/chrome";
import { goTo } from "../board/goTo";
import { useUi } from "../board/uiState";
import { useDocSelect } from "../board/useDocSelect";
import { chatLayoutStore, frameOf, freeArea } from "../chat/layout";
import { commentLabel, isDetached } from "../doc/comment";
import type { CanvasDoc } from "../doc/schema";
import { shortAge } from "../finder/search";
import { AnchorIcon } from "./CommentThread";
import {
   COMMENT_FILTERS,
   type CommentFilter,
   commentList,
   commentsStore,
   lastActivity,
   openCount,
} from "./search";

/** The comments panel's button, next to the Finder's: the count of open comments. */
export const CommentsButton = memo(function CommentsButton({ board }: { board: Board }) {
   const open = useUi(board.ui, (s) => s.comments);
   const count = useDocSelect(board, openCount);
   return (
      <div className={cn(PANEL, "p-1")}>
         <Tooltip content="Comments">
            <Button
               variant="ghost"
               size="sm"
               aria-label={`Comments${count ? `, ${count} open` : ""}`}
               aria-expanded={open}
               className={cn(
                  "relative h-8 min-w-8 gap-1 rounded-md px-1.5 text-muted-foreground [&_svg]:size-4",
                  open && "bg-accent text-foreground",
               )}
               onClick={board.toggleComments}
            >
               <MessageSquare />
               {count > 0 && (
                  <span className="text-xs font-medium tabular-nums text-foreground">{count}</span>
               )}
            </Button>
         </Tooltip>
      </div>
   );
});

/**
 * The comments panel (ADR 0049): a floating panel in the Finder's place (one of the two at a time)
 * that lists the board's comments, the last active first, with a search over their messages and the
 * filters Open, Resolved and All. A row click shows the comment's place and opens its card (a
 * resolved one shows on the board while its card is open). Open and the filter are kept per
 * Session. Must render inside `BoardView`'s React Flow provider.
 */
export const CommentsPanel = memo(function CommentsPanel({
   board,
   sessionId,
}: {
   board: Board;
   sessionId: string;
}) {
   const open = useUi(board.ui, (s) => s.comments);
   const store = useMemo(() => commentsStore(sessionId), [sessionId]);
   // Kept per Session (`BoardView` starts the board with it).
   useEffect(() => {
      if (store.get().open !== open) store.set({ ...store.get(), open });
   }, [open, store]);
   if (!open) return null;
   return <Panel board={board} sessionId={sessionId} />;
});

function Panel({ board, sessionId }: { board: Board; sessionId: string }) {
   const store = useMemo(() => commentsStore(sessionId), [sessionId]);
   const { filter } = useStoredValue(store);
   const [query, setQuery] = useState("");
   // Rows with where each comment is: re-rendered when a comment or its element's name changes.
   const rows = useDocSelect(
      board,
      useCallback(
         (doc: CanvasDoc) =>
            commentList(doc, filter, query).map((c) => ({
               c,
               label: commentLabel(doc, c),
               detached: isDetached(doc, c),
            })),
         [filter, query],
      ),
      (a, b) =>
         a.length === b.length &&
         a.every((x, i) => {
            const y = b[i]!;
            return x.c === y.c && x.label === y.label && x.detached === y.detached;
         }),
   );
   const now = useNow();
   const rf = useReactFlow();
   const width = useViewportStore((s) => s.width);
   const height = useViewportStore((s) => s.height);

   const go = (id: string) => {
      const c = board.find(id);
      if (c?.type !== "comment") return;
      // In the part of the board the Master Chat leaves free.
      const room = { w: width, h: height };
      const chat = chatLayoutStore(sessionId).get();
      goTo(board, id, { rf, free: freeArea(room, chat.minimized ? null : frameOf(chat, room)) });
      board.openComment(id, c.resolved);
   };

   const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      board.ui.set({ comments: false });
      (document.activeElement as HTMLElement | null)?.blur();
   };

   return (
      <section
         aria-label="Comments"
         className={cn(PANEL, "flex max-h-[22rem] min-h-0 w-72 flex-col gap-2 p-2")}
         onKeyDown={onKeyDown}
      >
         <div className="flex h-8 shrink-0 items-center gap-2 rounded-lg bg-muted px-2 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
            <Search className="size-3.5 shrink-0" />
            <input
               {...noAutocorrect}
               type="search"
               aria-label="Search comments"
               placeholder="Search comments"
               value={query}
               className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
               onChange={(e) => setQuery(e.target.value)}
               onKeyDown={(e) => {
                  if (e.key === "Enter" && rows[0]) {
                     e.preventDefault();
                     go(rows[0].c.id);
                  }
               }}
            />
         </div>
         <ToggleGroup
            type="single"
            aria-label="Show"
            className="h-7 shrink-0 self-start"
            value={filter}
            onValueChange={(v) => {
               if (v) store.set({ ...store.get(), filter: v as CommentFilter });
            }}
         >
            {COMMENT_FILTERS.map((f) => (
               <ToggleGroupItem key={f.id} value={f.id} className="px-2.5">
                  {f.label}
               </ToggleGroupItem>
            ))}
         </ToggleGroup>
         {rows.length ? (
            <ScrollArea className="min-h-0">
               <ul className="flex flex-col">
                  {rows.map(({ c, label, detached }) => {
                     const replies = c.messages.length - 1;
                     return (
                        <li key={c.id}>
                           <button
                              type="button"
                              className={cn(
                                 "flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                                 c.resolved && "text-muted-foreground",
                              )}
                              onClick={() => go(c.id)}
                           >
                              <span className="flex w-full items-center gap-2 text-[11px] text-muted-foreground">
                                 <AnchorIcon
                                    anchor={c.anchor}
                                    detached={detached}
                                    className={cn("size-3", detached && "text-orange-500")}
                                 />
                                 <span className="min-w-0 flex-1 truncate">{label}</span>
                                 <span className="shrink-0 tabular-nums">
                                    {c.resolved ? "resolved" : shortAge(lastActivity(c), now)}
                                 </span>
                              </span>
                              <span className="line-clamp-2 text-sm">{c.messages[0]?.text}</span>
                              {replies > 0 && (
                                 <span className="text-[11px] text-muted-foreground">
                                    {replies === 1 ? "1 reply" : `${replies} replies`}
                                 </span>
                              )}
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
                  : filter === "resolved"
                    ? "No resolved comments"
                    : filter === "open"
                      ? "No open comments"
                      : "No comments yet"}
            </p>
         )}
      </section>
   );
}
