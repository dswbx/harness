import {
   ALL_CHANGES,
   type DiffScope,
   diffWindowUrl,
   openWindow,
   useStoredValue,
} from "@harness/api";
import {
   FileRow,
   isViewed,
   LineCounts,
   setViewed,
   UNCOMMITTED,
   useCommits,
   useDiff,
   viewedStore,
} from "@harness/frontend-kit/changes";
import {
   Button,
   cn,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuLabel,
   DropdownMenuSeparator,
   DropdownMenuTrigger,
   ScrollArea,
   Tooltip,
} from "@harness/ui";
import type { NodeProps } from "@xyflow/react";
import { AppWindow, Check, ChevronDown, FileDiff, RefreshCw } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { type Board, useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { diffLabel } from "../doc/diff";
import { PLACE_MIN } from "../doc/make";
import type { DiffElement, DiffScopeKind } from "../doc/schema";
import { EmbedShell } from "./EmbedNode";

/** Under this height (canvas px) only the header shows: a summary chip. */
const CHIP_H = 80;
/** From this height a new diff shows its files open; below it they start folded (a file list). */
const OPEN_H = 260;
/** Commits offered in the scope menu. */
const MENU_COMMITS = 15;

/** The git range a diff element shows. */
export function scopeOf(el: Pick<DiffElement, "scope" | "sha" | "title">): DiffScope {
   if (el.scope === "all") return ALL_CHANGES;
   if (el.scope === "commit" && el.sha)
      return { from: `${el.sha}^`, to: el.sha, label: diffLabel(el), sel: [el.sha] };
   return UNCOMMITTED;
}

/** The sticky file rows: opaque on the card, so the diff scrolls under them. */
const ROW = "bg-card hover:bg-[color-mix(in_oklab,var(--accent)_50%,var(--card))]";

/**
 * A `diff` element: the Workspace's changes as the chat's diff panel shows them, live (git status
 * polling), from the kit's diff parts. The header (scope, counts, refresh, diff window) works outside
 * interact mode; the files scroll, fold and select text in interact mode (double-click or Enter).
 * Short: the header alone. Fold state is the element's own (not saved); viewed marks are the
 * Session's, shared with the diff panel.
 */
export function DiffNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as DiffElement;
   const api = board.store.api;
   const scope = useMemo(() => scopeOf(el), [el]);
   // A commit's diff does not change: no polling, no reload on every change of the Workspace.
   const d = useDiff(api, scope, "", { live: el.scope !== "commit" });
   const vStore = viewedStore(api.sessionId);
   const viewed = useStoredValue(vStore);
   // Paths whose fold differs from the default (open when the element was tall enough at mount).
   const [openByDefault] = useState(() => el.h >= OPEN_H);
   const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
   const isOpen = (path: string) => openByDefault !== flipped.has(path);
   const flip = (path: string) =>
      setFlipped((f) => {
         const n = new Set(f);
         if (!n.delete(path)) n.add(path);
         return n;
      });
   const sum = (k: "additions" | "deletions") => d.files.reduce((s, f) => s + f[k], 0);
   const chip = el.h < CHIP_H;
   const live = el.scope !== "commit";

   const openViewer = () =>
      void openWindow(`diff-${api.sessionId}`, diffWindowUrl({ sessionId: api.sessionId }, scope), {
         title: `Diff: ${scope.label}`,
         remember: "diff",
         overlayTitleBar: true,
      });

   const header = (
      <div
         className={cn(
            "flex h-11 shrink-0 items-center gap-1.5 pr-1.5 pl-3 text-xs",
            !chip && "border-b",
         )}
      >
         <FileDiff className="size-4 shrink-0 text-muted-foreground" />
         <ScopeMenu board={board} el={el} />
         {d.diff && (
            <span className="flex min-w-0 shrink items-center gap-1.5 text-muted-foreground">
               <span className="truncate">
                  {d.files.length} {d.files.length === 1 ? "file" : "files"}
               </span>
               <LineCounts additions={sum("additions")} deletions={sum("deletions")} />
            </span>
         )}
         <div className="flex-1" />
         {live && (
            <Tooltip content="Refresh" side="bottom">
               <Button
                  size="icon"
                  variant="ghost"
                  className="nodrag size-7 shrink-0"
                  aria-label="Refresh diff"
                  disabled={d.noRepo}
                  onClick={d.refresh}
               >
                  <RefreshCw />
               </Button>
            </Tooltip>
         )}
         <Tooltip content="Open in diff window" side="bottom">
            <Button
               size="icon"
               variant="ghost"
               className="nodrag size-7 shrink-0"
               aria-label="Open in diff window"
               disabled={d.noRepo}
               onClick={openViewer}
            >
               <AppWindow />
            </Button>
         </Tooltip>
      </div>
   );

   const [minW, minH] = PLACE_MIN.diff;
   return (
      <EmbedShell
         id={id}
         selected={selected}
         frame="card"
         version={0}
         header={header}
         // The clip goes on the body, not the card: the resize handles sit on the card's edge.
         // `isolate`: the sticky file rows (z-10) stay under the resize lines.
         bodyClassName={cn("isolate overflow-hidden rounded-b-2xl", chip && "hidden")}
         minWidth={minW}
         minHeight={minH}
      >
         {d.noRepo ? (
            <Message>This folder is not a git repository.</Message>
         ) : (
            <ScrollArea className="h-full">
               {d.error && (
                  <p
                     role="alert"
                     className="select-text border-b px-3 py-2 text-xs text-destructive"
                  >
                     {d.error}
                  </p>
               )}
               {!d.diff ? (
                  !d.error && <Message>Loading…</Message>
               ) : d.files.length === 0 ? (
                  <Message>
                     {el.scope === "uncommitted" ? "No uncommitted changes." : "No changes."}
                  </Message>
               ) : (
                  <div className="pb-1">
                     {d.files.map((f) => (
                        <FileRow
                           key={f.path}
                           file={f}
                           rowClassName={ROW}
                           root={d.workspace?.repo_root}
                           open={isOpen(f.path)}
                           onToggle={() => flip(f.path)}
                           viewed={isViewed(viewed, f)}
                           onViewed={(on) => {
                              vStore.set(setViewed(vStore.get(), f, on));
                              // Done with it: fold it away, as in the diff panel.
                              if (on && isOpen(f.path)) flip(f.path);
                           }}
                        />
                     ))}
                  </div>
               )}
            </ScrollArea>
         )}
      </EmbedShell>
   );
}

function Message({ children }: { children: string }) {
   return <p className="p-3 text-xs text-muted-foreground">{children}</p>;
}

/** The scope picker: uncommitted, all changes, or one of the latest commits. One undo step. */
function ScopeMenu({ board, el }: { board: Board; el: DiffElement }) {
   const pick = (scope: DiffScopeKind, commit?: { sha: string; title: string }) =>
      board.setDiffScope(el.id, scope, commit);
   return (
      <DropdownMenu>
         <DropdownMenuTrigger asChild>
            <Button
               variant="outline"
               size="sm"
               className="nodrag h-7 min-w-0 shrink gap-1 px-2 text-xs font-medium"
               aria-label="Diff scope"
            >
               <span className="truncate">{diffLabel(el)}</span>
               <ChevronDown className="size-3.5 shrink-0 opacity-70" />
            </Button>
         </DropdownMenuTrigger>
         <DropdownMenuContent align="start" className="w-72">
            <ScopeItem on={el.scope === "uncommitted"} onSelect={() => pick("uncommitted")}>
               Uncommitted changes
            </ScopeItem>
            <ScopeItem on={el.scope === "all"} onSelect={() => pick("all")}>
               All changes
            </ScopeItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
               Commits
            </DropdownMenuLabel>
            <CommitItems board={board} el={el} onPick={(c) => pick("commit", c)} />
         </DropdownMenuContent>
      </DropdownMenu>
   );
}

function ScopeItem({
   on,
   onSelect,
   children,
}: {
   on: boolean;
   onSelect: () => void;
   children: ReactNode;
}) {
   return (
      <DropdownMenuItem onSelect={onSelect}>
         <Check className={cn("size-3.5", !on && "invisible")} />
         <span className="truncate">{children}</span>
      </DropdownMenuItem>
   );
}

/** The latest commits, read when the menu opens (its content mounts only then). */
function CommitItems({
   board,
   el,
   onPick,
}: {
   board: Board;
   el: DiffElement;
   onPick: (c: { sha: string; title: string }) => void;
}) {
   const commits = useCommits(board.store.api);
   if (!commits.length)
      return <p className="px-2 py-1.5 text-xs text-muted-foreground">No commits.</p>;
   return commits.slice(0, MENU_COMMITS).map((c) => (
      <ScopeItem
         key={c.sha}
         on={el.scope === "commit" && el.sha === c.sha}
         onSelect={() => onPick({ sha: c.sha, title: `${c.short} ${c.subject}` })}
      >
         <span className="font-mono text-muted-foreground">{c.short}</span> {c.subject}
      </ScopeItem>
   ));
}
