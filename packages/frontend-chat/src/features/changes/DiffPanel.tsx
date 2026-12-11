import {
   type Diff,
   diffWindowUrl,
   errText,
   type LineCommentState,
   openWindow,
   type SessionApi,
   useGitStatus,
   useStoredValue,
   type WorkspaceInfo,
} from "@harness/api";
import {
   CommentCount,
   DiffViewer,
   type FilePatch,
   LineCounts,
   splitPatch,
} from "@harness/frontend-kit/changes";
import { activeCommentsOn } from "@harness/frontend-kit/review";
import { shortText, useHotwords } from "@harness/frontend-kit/voice";
import {
   Button,
   cn,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuSub,
   DropdownMenuSubContent,
   DropdownMenuSubTrigger,
   DropdownMenuTrigger,
   ScrollArea,
   Tooltip,
} from "@harness/ui";
import {
   AppWindow,
   ChevronRight,
   Circle,
   CircleCheck,
   Copy,
   MoreHorizontal,
   RefreshCw,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { fileTarget, recordChat, rowAction } from "../../lib/voice";
import { PanelHeader } from "../../panels/PanelHeader";
import { useLineComments } from "../review/useLineComments";
import { CommitsPane, useCommits } from "./CommitsPane";
import { type DiffScope, selectionScope } from "./scope";
import { isViewed, setViewed, viewedStore } from "./viewed";

export { ALL_CHANGES, type DiffScope } from "./scope";

const copy = (text: string) => void navigator.clipboard.writeText(text).catch(() => {});

/** Per-file actions. Copy is a submenu so more top-level entries fit later. */
function FileMenu({ path, root }: { path: string; root: string | null | undefined }) {
   const name = path.slice(path.lastIndexOf("/") + 1);
   return (
      <DropdownMenu>
         <DropdownMenuTrigger
            aria-label={`Actions for ${path}`}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground data-[state=open]:bg-accent"
            onClick={(e) => e.stopPropagation()}
         >
            <MoreHorizontal className="size-4" />
         </DropdownMenuTrigger>
         <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuSub>
               <DropdownMenuSubTrigger>
                  <Copy /> Copy
               </DropdownMenuSubTrigger>
               <DropdownMenuSubContent>
                  {root && (
                     <DropdownMenuItem onSelect={() => copy(`${root.replace(/\/$/, "")}/${path}`)}>
                        Absolute path
                     </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => copy(path)}>Relative path</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => copy(name)}>Filename</DropdownMenuItem>
               </DropdownMenuSubContent>
            </DropdownMenuSub>
         </DropdownMenuContent>
      </DropdownMenu>
   );
}

/** One collapsible file: name, folder, +/−, viewed and actions; the condensed unified diff when open. */
function FileRow({
   api,
   file,
   comments,
   root,
   open,
   onToggle,
   viewed,
   onViewed,
}: {
   api: SessionApi;
   file: FilePatch;
   comments: readonly LineCommentState[];
   root: string | null | undefined;
   open: boolean;
   onToggle: () => void;
   viewed: boolean;
   onViewed: (on: boolean) => void;
}) {
   const slash = file.path.lastIndexOf("/");
   return (
      <div>
         {/* Sticky while its diff scrolls by, so the file in view stays named. Opaque bg under the hover tint.
             Opening changes nothing that moves the row (ADR 0046): it is always sticky (a closed row has no room to
             stick, and the same layer keeps pixel snapping the same), and the line under it is an inset shadow, not a
             border that would take 1px from the height. */}
         <div
            className={cn(
               "group sticky top-0 z-10 flex h-8 items-center gap-1.5 bg-background pr-2 pl-2 text-sm hover:bg-[color-mix(in_oklab,var(--accent)_50%,var(--background))]",
               open && "shadow-[inset_0_-1px_0_var(--border)]",
            )}
         >
            <button
               className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left"
               aria-expanded={open}
               onClick={onToggle}
            >
               <ChevronRight
                  className={cn(
                     "size-3.5 shrink-0 text-muted-foreground transition-transform",
                     open && "rotate-90",
                  )}
               />
               {/* Baseline: the mono counts and the small folder name line up with the file name's text. */}
               <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                  <span className={cn("shrink-0 truncate", viewed && "text-muted-foreground")}>
                     {file.path.slice(slash + 1)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                     {slash > 0 ? file.path.slice(0, slash) : ""}
                  </span>
                  <CommentCount n={activeCommentsOn(comments, file.path)} />
                  <LineCounts
                     additions={file.additions}
                     deletions={file.deletions}
                     className={cn(viewed && "opacity-50")}
                  />
               </span>
            </button>
            <Tooltip content={viewed ? "Mark as not viewed" : "Mark as viewed"}>
               <button
                  aria-label={
                     viewed ? `Mark ${file.path} as not viewed` : `Mark ${file.path} as viewed`
                  }
                  aria-pressed={viewed}
                  className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  onClick={() => onViewed(!viewed)}
               >
                  {viewed ? (
                     <CircleCheck className="size-4 text-emerald-500" />
                  ) : (
                     <Circle className="size-4" />
                  )}
               </button>
            </Tooltip>
            <FileMenu path={file.path} root={root} />
         </div>
         {open && (
            <div className="mb-2 border-b">
               <DiffViewer api={api} file={file} comments={comments} mode="unified" wrap />
            </div>
         )}
      </div>
   );
}

export function DiffPanel({
   api,
   scope,
   onScope,
   refreshKey,
   onRefresh,
}: {
   api: SessionApi;
   scope: DiffScope;
   onScope: (s: DiffScope) => void;
   /** Changes whenever the Session log says the Workspace may have changed. */
   refreshKey: string;
   /** Also called by Refresh, for what the host shows of the same Workspace. */
   onRefresh?: () => void;
}) {
   const [workspace, setWorkspace] = useState<WorkspaceInfo | null | undefined>(undefined);
   const [diff, setDiff] = useState<Diff | null>(null);
   const [error, setError] = useState<string | null>(null);
   const [open, setOpen] = useState<Set<string>>(new Set());
   const comments = useLineComments(api);
   /** Bumped by Refresh and by a status change seen while polling: commits reload too. */
   const [tick, setTick] = useState(0);
   const commits = useCommits(api, `${refreshKey}:${tick}`);

   useEffect(() => {
      let off = false;
      api.workspace()
         .then((w) => !off && setWorkspace(w))
         .catch(() => !off && setWorkspace(null));
      return () => {
         off = true;
      };
   }, [api]);

   const noRepo = workspace !== undefined && !workspace?.repo_root;

   // A change seen by polling reloads the diff and the commits.
   const { status, changes } = useGitStatus(api, {
      enabled: !!workspace?.repo_root,
      refreshKey: `${refreshKey}:${tick}`,
   });
   useEffect(() => {
      if (changes) setTick((t) => t + 1);
   }, [changes]);

   // `off` drops a slower earlier response that lands after a later one.
   // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey and tick only retrigger
   useEffect(() => {
      if (!workspace?.repo_root) return;
      let off = false;
      setError(null);
      api.gitDiff(scope.from, scope.to).then(
         (d) => !off && setDiff(d),
         (e) => !off && setError(errText(e)),
      );
      return () => {
         off = true;
      };
   }, [api, workspace, scope.from, scope.to, refreshKey, tick]);

   const files = useMemo(() => (diff ? splitPatch(diff.patch) : []), [diff]);
   // Voice actions (ADR 0047): the files the user opens and the range picked; changed files' names as hotwords.
   useHotwords("chat", () => ({
      labels: files.map((f) => ({ id: f.path, label: fileTarget(f.path).label })),
   }));
   const toggle = (path: string) => {
      if (!open.has(path))
         recordChat(rowAction(fileTarget(path, "changed file"), ` (${path}) in Changes`));
      setOpen((o) => {
         const n = new Set(o);
         if (!n.delete(path)) n.add(path);
         return n;
      });
   };
   const sum = (k: "additions" | "deletions") => files.reduce((s, f) => s + f[k], 0);
   const vStore = viewedStore(api.sessionId);
   const viewed = useStoredValue(vStore);
   const viewedCount = files.filter((f) => isViewed(viewed, f)).length;
   const markViewed = (f: FilePatch, on: boolean) => {
      vStore.set(setViewed(vStore.get(), f, on));
      // Done with it: fold it away.
      if (on) setOpen((o) => (o.has(f.path) ? new Set([...o].filter((p) => p !== f.path)) : o));
   };

   const openViewer = () =>
      void openWindow(`diff-${api.sessionId}`, diffWindowUrl({ sessionId: api.sessionId }, scope), {
         title: `Diff: ${scope.label}`,
         remember: "diff",
         overlayTitleBar: true,
      });

   return (
      <>
         <PanelHeader
            title={scope.label}
            titleHint={scope.label}
            openWindow={{ label: "Open diff viewer", onOpen: openViewer, disabled: noRepo }}
            menu={
               <DropdownMenuItem disabled={noRepo} onSelect={openViewer}>
                  <AppWindow /> Open diff viewer
               </DropdownMenuItem>
            }
         >
            {diff && (
               <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  {files.length} {files.length === 1 ? "file" : "files"}
                  <LineCounts additions={sum("additions")} deletions={sum("deletions")} />
               </span>
            )}
            {files.length > 0 && (
               <span className="ml-2 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                  {viewedCount}/{files.length} viewed
               </span>
            )}
            <div className="flex-1" />
            <Tooltip content="Refresh" side="bottom">
               <Button
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  aria-label="Refresh diff"
                  disabled={noRepo}
                  onClick={() => {
                     setTick((t) => t + 1);
                     onRefresh?.();
                  }}
               >
                  <RefreshCw />
               </Button>
            </Tooltip>
         </PanelHeader>
         {noRepo ? (
            <p className="p-4 text-sm text-muted-foreground">
               This Session's folder is not a git repository, so there is nothing to diff.
            </p>
         ) : (
            <>
               {error && (
                  <p role="alert" className="border-b px-3 py-2 text-xs text-destructive">
                     {error}
                  </p>
               )}
               <ScrollArea className="min-h-0 flex-1">
                  <div className="py-1">
                     {!diff ? (
                        !error && <p className="p-3 text-xs text-muted-foreground">Loading...</p>
                     ) : files.length === 0 ? (
                        <p className="p-3 text-xs text-muted-foreground">No changes.</p>
                     ) : (
                        files.map((f) => (
                           <FileRow
                              key={f.path}
                              api={api}
                              file={f}
                              comments={comments}
                              root={workspace?.repo_root}
                              open={open.has(f.path)}
                              onToggle={() => toggle(f.path)}
                              viewed={isViewed(viewed, f)}
                              onViewed={(on) => markViewed(f, on)}
                           />
                        ))
                     )}
                  </div>
               </ScrollArea>
               <CommitsPane
                  commits={commits}
                  sel={scope.sel}
                  tipSide="left"
                  uncommitted={status?.files.length}
                  onSelect={(sel) => {
                     const next = selectionScope(sel, commits);
                     recordChat({
                        kind: "row.select",
                        target: { id: next.label, label: next.label, type: "diff range" },
                        text: `showed the changes of "${shortText(next.label)}"`,
                     });
                     onScope(next);
                  }}
               />
            </>
         )}
      </>
   );
}
