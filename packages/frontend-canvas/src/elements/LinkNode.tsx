import { issueKeyOfUrl, type PrRefKey, repoName, usePr } from "@harness/api";
import {
   IssueCardBody,
   IssueChip,
   IssuePreview,
   type IssuePreviewRelated,
   type IssueRefs,
   useIssue,
} from "@harness/frontend-kit/issueRefs";
import { PrCardBody, PrChipBare, PrPreview, type PrRefs } from "@harness/frontend-kit/prRefs";
import { cn, Popover, PopoverAnchor, PopoverContent, ScrollArea, Tooltip } from "@harness/ui";
import { type NodeProps, NodeResizer } from "@xyflow/react";
import { ExternalLink } from "lucide-react";
import {
   type MouseEvent as ReactMouseEvent,
   type ReactNode,
   type SyntheticEvent,
   useEffect,
   useLayoutEffect,
   useMemo,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import { type Board, useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { linksByIssue, relatedNotOnBoard } from "../board/linearLinks";
import { useUi } from "../board/uiState";
import { linkLabel, showsAsChip } from "../doc/link";
import type { LinkElement } from "../doc/schema";
import { LinkCard } from "./LinkCard";
import { useLiveLink } from "./liveLink";
import { HiddenHandle, NotOnBoard, resizeGesture, resizerLook, useShift } from "./nodeParts";

/** The preview image's copy in the Session as a data URL; null while it loads or when there is none. */
function useStoredImage(board: Board, path: string | undefined): string | null {
   const [url, setUrl] = useState<string | null>(
      () => (path && board.store.imageNow(path)) || null,
   );
   useEffect(() => {
      if (!path) return setUrl(null);
      let live = true;
      const now = board.store.imageNow(path);
      if (now) return setUrl(now);
      board.store.image(path).then(
         (u) => live && setUrl(u),
         () => live && setUrl(null),
      );
      return () => {
         live = false;
      };
   }, [board, path]);
   return url;
}

/** A ⌘-click (Ctrl-click) waits this long for a second click: ⌘ double-click starts a side chat. */
const OPEN_DELAY = 250;

/**
 * A ⌘-click (Ctrl-click) handler that opens link `id` in the default browser, unless the click is
 * the first of a ⌘ double-click.
 */
function useModClickOpen(board: Board, id: string) {
   const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
   useEffect(() => () => clearTimeout(timer.current), []);
   return (e: ReactMouseEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.button !== 0) return;
      clearTimeout(timer.current);
      if (e.detail === 1) timer.current = setTimeout(() => board.openLink(id), OPEN_DELAY);
   };
}

/**
 * The chip's text while it is edited: all of it selected at first. Enter, a click outside and blur
 * save; Escape drops the draft (the board's `stopEditing`). Empty text shows the short URL again.
 * Quick fill below it puts in the page's title or the short URL.
 */
function ChipTextField({ board, el }: { board: Board; el: LinkElement }) {
   const short = linkLabel(el.url);
   const [text, setText] = useState(() => el.label ?? short);
   const draft = useRef(text);
   draft.current = text;
   const input = useRef<HTMLInputElement>(null);
   const id = el.id;
   useEffect(
      () =>
         board.onLeaveEdit(id, (save) => {
            if (save) board.setLinkLabel(id, draft.current);
         }),
      [board, id],
   );
   useLayoutEffect(() => {
      const raf = requestAnimationFrame(() => {
         input.current?.focus({ preventScroll: true });
         input.current?.select();
      });
      return () => cancelAnimationFrame(raf);
   }, []);
   const fill = (value: string) => {
      draft.current = value;
      board.stopEditing();
   };
   const title = el.preview?.title;
   const option = (label: string, value: string) => (
      <button
         type="button"
         // The text field keeps the focus: its blur would save the draft first.
         onMouseDown={(e) => e.preventDefault()}
         onClick={() => fill(value)}
         className="flex w-full min-w-0 items-center gap-1 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
      >
         <span className="shrink-0 text-muted-foreground">{label}</span>
         <span className="min-w-0 truncate">{value}</span>
      </button>
   );
   return (
      <Popover open>
         <PopoverAnchor asChild>
            <input
               ref={input}
               value={text}
               aria-label="Link text"
               spellCheck={false}
               autoComplete="off"
               onChange={(e) => setText(e.target.value)}
               onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  board.stopEditing();
               }}
               onBlur={() => {
                  // The window lost the focus (another app): stay in edit mode.
                  if (document.hasFocus()) board.stopEditing();
               }}
               className="nodrag nopan nowheel min-w-0 flex-1 bg-transparent text-sm outline-none select-text"
            />
         </PopoverAnchor>
         <PopoverContent
            side="bottom"
            align="start"
            sideOffset={10}
            data-element={id}
            className="w-72 select-none"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
         >
            <div className="px-2 pt-1 pb-0.5 text-[11px] font-medium text-muted-foreground">
               Quick fill
            </div>
            {title && option("Page title:", title)}
            {option("URL:", short)}
         </PopoverContent>
      </Popover>
   );
}

const CHIP_FRAME =
   "flex h-full w-full items-center gap-2 overflow-hidden rounded-lg border border-border bg-card px-3 text-card-foreground shadow-sm";
const CARD_FRAME =
   "flex h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-card px-3 py-2.5 text-card-foreground shadow-sm";

/**
 * A link to a Linear issue while Linear is connected (ADR 0045): the live issue, not the page's
 * preview (the page needs a login). A chip (`display` "link"): `IssueChip`, bare (this node opens
 * the link itself). A card: `IssueCardBody`, a skeleton while it loads. An issue that is missing or
 * not allowed shows its key, with a hint.
 */
function LinearLink({ refs, el }: { refs: IssueRefs; el: LinkElement }) {
   const key = issueKeyOfUrl(el.url)!;
   const entry = useIssue(refs, key);
   const chip = el.display === "link";
   if (entry.status === "found" && !chip)
      return (
         <div className={CARD_FRAME} data-linear-card>
            <IssueCardBody
               issue={entry.issue}
               workspace={refs.workspace?.name}
               // With `fill` the description takes every whole line the card has room for.
               lines={20}
               footer
               fill
               // Room for the corner "Open link" button (size-7 at right-2) over the age.
               headerClassName="pr-7"
               className="min-h-0 flex-1"
            />
         </div>
      );
   if (entry.status === "loading" && !chip)
      return (
         <div className={cn(CARD_FRAME, "animate-pulse gap-2")} data-linear-card="loading">
            <div className="font-mono text-xs text-muted-foreground">{key}</div>
            <div className="h-4 w-3/4 rounded bg-muted" />
            <div className="h-3 w-1/2 rounded bg-muted" />
         </div>
      );
   const hint =
      entry.status === "missing" || entry.status === "no_access" ? "No access" : undefined;
   const body = (
      <>
         <IssueChip bare issueKey={key} url={el.url} className="min-w-0 truncate" />
         {hint && <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>}
      </>
   );
   return chip ? (
      <div className={CHIP_FRAME}>{body}</div>
   ) : (
      <div className={cn(CHIP_FRAME, "rounded-xl")}>{body}</div>
   );
}

/**
 * A link to a GitHub PR while `gh` is signed in: the live PR, not the page's preview. A chip (`display` "link"):
 * `PrChipBare` (this node opens the link itself). A card: `PrCardBody`, a skeleton while it loads. A PR that is
 * missing or cannot be looked up shows its ref, with a hint.
 */
function PrLink({ refs, prKey, el }: { refs: PrRefs; prKey: PrRefKey; el: LinkElement }) {
   const entry = usePr(refs.store, prKey);
   const chip = el.display === "link";
   const ref = `${repoName(prKey.repo)}#${prKey.number}`;
   if (entry.status === "found" && !chip)
      return (
         <div className={CARD_FRAME} data-pr-link-card>
            <PrCardBody
               pr={entry.pr}
               // Room for the corner "Open link" button (size-7 at right-2) over the age.
               headerClassName="pr-7"
               className="min-h-0 flex-1"
            />
         </div>
      );
   if (entry.status === "loading" && !chip)
      return (
         <div className={cn(CARD_FRAME, "animate-pulse gap-2")} data-pr-link-card="loading">
            <div className="font-mono text-xs text-muted-foreground">{ref}</div>
            <div className="h-4 w-3/4 rounded bg-muted" />
            <div className="h-3 w-1/2 rounded bg-muted" />
         </div>
      );
   const hint =
      entry.status === "missing" || entry.status === "unavailable" ? "No access" : undefined;
   const body = (
      <>
         <PrChipBare entry={entry} text={ref} className="min-w-0 truncate" />
         {hint && <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>}
      </>
   );
   return chip ? (
      <div className={CHIP_FRAME}>{body}</div>
   ) : (
      <div className={cn(CHIP_FRAME, "rounded-xl")}>{body}</div>
   );
}

/** Longest issue title in the "+N not on board" hover text. */
const HINT_TITLE = 48;

/**
 * "+N not on board" on a Linear link whose issue is known: its parent, blockers and sub-issues
 * that have no Linear link on the board (`relatedNotOnBoard`). A click adds them as issue cards.
 */
function IssueNotOnBoard({ board, refs, el }: { board: Board; refs: IssueRefs; el: LinkElement }) {
   const entry = useIssue(refs, issueKeyOfUrl(el.url)!);
   const issue = entry.status === "found" ? entry.issue : null;
   const related = () => (issue ? relatedNotOnBoard(board.doc(), issue) : null);
   // A string, so the snapshot stays the same while the keys do.
   const keys = useSyncExternalStore(board.store.subscribe, () => {
      const r = related();
      return r ? [...r.left, ...r.right].map((i) => i.identifier).join(" ") : "";
   });
   if (!keys) return null;
   const r = related()!;
   const all = [...r.left, ...r.right];
   const cut = (t: string) => (t.length > HINT_TITLE ? `${t.slice(0, HINT_TITLE - 1)}…` : t);
   const title = ["Add to the board:", ...all.map((i) => `${i.identifier} ${cut(i.title)}`)].join(
      "\n",
   );
   return (
      <NotOnBoard
         count={all.length}
         title={title}
         onAdd={() => {
            const now = related();
            if (now) board.placeIssueLinks(el.id, now.left, now.right);
         }}
      />
   );
}

/** The preview's width (`w-[400px]`) and its gap to the element. */
const PREVIEW_W = 400;
const PREVIEW_GAP = 10;

/**
 * Where the preview opens: right of the element when it fits in the window, else left, else below.
 * Radix only flips to the opposite side, and keeps a side where neither fits (off screen).
 */
function previewSide(id: string): "right" | "left" | "bottom" {
   const node = document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
   if (!node) return "right";
   const r = node.getBoundingClientRect();
   const need = PREVIEW_W + PREVIEW_GAP + 8;
   if (window.innerWidth - r.right >= need) return "right";
   if (r.left >= need) return "left";
   return "bottom";
}

/** Events in the preview (a portal) must not reach the node and the board: no select, side chat or menu. */
const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * The preview of live link `el` (double-click or Enter; `UiState.issuePreview`), anchored beside the element
 * (`children`) and following it as the board pans and zooms. It closes on Escape (the board's keys, or its own when
 * the focus is in it), a press outside, and when the element goes. `content` gets the Side chat here action.
 */
function PreviewPopover({
   board,
   el,
   label,
   enabled,
   content,
   children,
}: {
   board: Board;
   el: LinkElement;
   label: string;
   enabled: boolean;
   content: (onSideChat: () => void) => ReactNode;
   children: ReactNode;
}) {
   const id = el.id;
   const open = useUi(board.ui, (s) => s.issuePreview === id) && enabled;
   const side = useMemo(() => (open ? previewSide(id) : "right"), [open, id]);
   return (
      <Popover open={open} onOpenChange={(o) => !o && board.closeIssuePreview(id)}>
         <PopoverAnchor asChild>{children}</PopoverAnchor>
         {open && (
            <PopoverContent
               side={side}
               align="start"
               sideOffset={PREVIEW_GAP}
               updatePositionStrategy="always"
               hideWhenDetached
               role="dialog"
               aria-label={label}
               data-element={id}
               className="cv-ui nodrag nopan nowheel w-[400px] max-w-[calc(100vw-16px)] p-0"
               // Opened with Enter: the focus goes to its first button; by mouse it stays on the board.
               onOpenAutoFocus={(e) => !board.ui.get().issuePreviewFocus && e.preventDefault()}
               onCloseAutoFocus={(e) => e.preventDefault()}
               onClick={stop}
               onDoubleClick={stop}
               onPointerDown={stop}
               onMouseDown={stop}
               onContextMenu={stop}
            >
               <ScrollArea
                  className="max-h-[var(--radix-popover-content-available-height)]"
                  viewportClassName="max-h-[inherit] px-3 py-2.5"
               >
                  {content(() => {
                     board.closeIssuePreview(id);
                     board.select([id]);
                     board.sideChatOnSelection();
                  })}
               </ScrollArea>
            </PopoverContent>
         )}
      </Popover>
   );
}

/**
 * The issue preview of Linear link `el`. Related issues not on the board get "+ Add" (left of it: parent, blockers;
 * right: blocked issues, sub-issues, as "+N not on board" places them).
 */
function IssuePreviewPopover({
   board,
   refs,
   el,
   children,
}: {
   board: Board;
   refs: IssueRefs;
   el: LinkElement;
   children: ReactNode;
}) {
   const id = el.id;
   const open = useUi(board.ui, (s) => s.issuePreview === id) && refs.connected;
   // A string, so the snapshot stays the same while the keys do.
   const keys = useSyncExternalStore(board.store.subscribe, () =>
      open ? [...linksByIssue(board.doc()).keys()].join(" ") : "",
   );
   const related = useMemo<IssuePreviewRelated>(() => {
      const onBoard = new Set(keys.split(" "));
      return {
         placed: (key) => onBoard.has(key),
         add: (ref, rel) => {
            const left = rel === "parent" || rel === "blocked_by";
            board.placeIssueLinks(id, left ? [ref] : [], left ? [] : [ref]);
         },
         show: (key) => {
            const target = linksByIssue(board.doc()).get(key);
            if (!target) return;
            board.select([target]);
            board.reveal([target]);
         },
      };
   }, [board, id, keys]);
   return (
      <PreviewPopover
         board={board}
         el={el}
         label={`Linear issue ${issueKeyOfUrl(el.url) ?? ""}`}
         enabled={refs.connected}
         content={(onSideChat) => (
            <IssuePreview
               refs={refs}
               issueKey={issueKeyOfUrl(el.url)!}
               url={el.url}
               related={related}
               onSideChat={onSideChat}
            />
         )}
      >
         {children}
      </PreviewPopover>
   );
}

/**
 * A `link` element: a card with the page's preview, or a chip (`LinkCard`). A link with no preview
 * yet (made by another window, or the app closed while it was read) reads its page when shown.
 * ⌘-click (Ctrl-click) opens the page in the default browser, and so does a card's corner button.
 * A chip's text is edited in place (double-click, its toolbar or the menu). A Linear or PR link shows the live issue
 * or PR and opens its preview on double-click instead (⌘ double-click still starts a side chat). The toolbar over
 * a selected link is `LinkToolbar` (view).
 */
export function LinkNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as LinkElement;
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const shift = useShift(board);
   const loading = useUi(board.ui, (s) => s.fetching.includes(id));
   const stored = useStoredImage(board, el.preview?.imagePath);
   const missing = !el.preview;
   const onClick = useModClickOpen(board, id);
   // A Linear issue or a PR is shown from its service, not from its page (`CanvasStore.readLinkPreview` skips it).
   // Until the Linear status or the PR context is read, such a URL waits: it may not show as a page.
   const view = useLiveLink(el.url);
   const live = view.live;
   const waiting = view.waiting;
   useEffect(() => {
      if (live) board.store.fitLiveCard(id);
      else if (missing && !waiting) void board.fetchPreview(id);
   }, [board, id, missing, live, waiting]);
   const chip = live ? el.display === "link" : showsAsChip(el);
   const onDoubleClick = (e: ReactMouseEvent) => {
      // ⌘ double-click goes on to the board (a side chat); other links to the node's handler.
      if (!live || e.metaKey || e.ctrlKey) return;
      // Not from a portal in this node's tree (a chip's hover card): only the element itself.
      if (!e.currentTarget.contains(e.target as Node)) return;
      e.stopPropagation();
      // In a Group: the first double-click drills in, as on other elements.
      if (board.drillIn(id)) return;
      board.openIssuePreview(id);
   };
   const node = (
      // ⌘-click is a shortcut: the toolbar and the menu open the link too.
      <div
         className={cn("group relative h-full w-full", hover && "cv-drop-target")}
         onClick={onClick}
         onDoubleClick={onDoubleClick}
      >
         <HiddenHandle />
         <div className="h-full w-full">
            {view.live === "issue" ? (
               <LinearLink refs={view.issues} el={el} />
            ) : view.live === "pr" ? (
               <PrLink refs={view.prs} prKey={view.prKey} el={el} />
            ) : (
               <LinkCard
                  el={el}
                  image={stored ?? el.preview?.image}
                  loading={loading || missing}
                  editor={chip && editing ? <ChipTextField board={board} el={el} /> : undefined}
               />
            )}
         </div>
         {view.live === "issue" && <IssueNotOnBoard board={board} refs={view.issues} el={el} />}
         {!chip && (
            <Tooltip content="Open link" shortcut={["⌘", "click"]}>
               <button
                  type="button"
                  aria-label="Open link"
                  onClick={(e) => {
                     e.stopPropagation();
                     board.openLink(id);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  className={cn(
                     "nodrag nopan absolute top-2 right-2 flex size-7 items-center justify-center rounded-md border border-border bg-background/90 text-muted-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100",
                     selected && "opacity-100",
                  )}
               >
                  <ExternalLink className="size-3.5" />
               </button>
            </Tooltip>
         )}
         <NodeResizer
            isVisible={selected && single && !editing}
            keepAspectRatio={shift}
            minWidth={chip ? 120 : 200}
            minHeight={chip ? 32 : 80}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
   if (view.live === "issue")
      return (
         <IssuePreviewPopover board={board} refs={view.issues} el={el}>
            {node}
         </IssuePreviewPopover>
      );
   if (view.live === "pr")
      return (
         <PreviewPopover
            board={board}
            el={el}
            label={`Pull request ${repoName(view.prKey.repo)}#${view.prKey.number}`}
            enabled
            content={(onSideChat) => (
               <PrPreview refs={view.prs} prKey={view.prKey} url={el.url} onSideChat={onSideChat} />
            )}
         >
            {node}
         </PreviewPopover>
      );
   return node;
}
