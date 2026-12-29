import { diffWindowUrl, openWindow, type SessionApi, useStoredValue } from "@harness/api";
import {
   type DiffScope,
   type FilePatch,
   FileRow,
   isViewed,
   LineCounts,
   selectionScope,
   setViewed,
   useCommits,
   useDiff,
   viewedStore,
} from "@harness/frontend-kit/changes";
import { plural } from "@harness/frontend-kit/lib";
import { shortText, useHotwords } from "@harness/frontend-kit/voice";
import { Button, DropdownMenuItem, ScrollArea, Tooltip } from "@harness/ui";
import { AppWindow, RefreshCw } from "lucide-react";
import { useState } from "react";
import { fileTarget, recordChat, rowAction } from "../../lib/voice";
import { PanelHeader } from "../../panels/PanelHeader";
import { useLineComments } from "../review/useLineComments";
import { CommitsPane } from "./CommitsPane";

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
   const [open, setOpen] = useState<Set<string>>(new Set());
   const comments = useLineComments(api);
   const { workspace, noRepo, diff, files, error, status, tick, refresh } = useDiff(
      api,
      scope,
      refreshKey,
   );
   const commits = useCommits(api, `${refreshKey}:${tick}`);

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
                  {plural(files.length, "file")}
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
                     refresh();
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
