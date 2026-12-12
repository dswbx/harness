import {
   type Diff,
   type DiffScope,
   errText,
   type SessionApi,
   useGitStatus,
   type WorkspaceInfo,
} from "@harness/api";
import { useEffect, useMemo, useRef, useState } from "react";
import { type FilePatch, splitPatch } from "./diff";

export type DiffState = {
   /** `undefined` while loading, `null` when it could not be read. */
   workspace: WorkspaceInfo | null | undefined;
   noRepo: boolean;
   diff: Diff | null;
   files: FilePatch[];
   error: string | null;
   status: ReturnType<typeof useGitStatus>["status"];
   /** Bumped by `refresh` and by a status change seen while polling: commits reload too. */
   tick: number;
   refresh: () => void;
};

/**
 * The data part of a diff view: Workspace, git status polling, the diff of `scope` split per file.
 * `live` false (a fixed range, e.g. one commit): no polling, the diff loads once per range or refresh.
 */
export function useDiff(
   api: Pick<SessionApi, "sessionId" | "workspace" | "gitStatus" | "gitDiff">,
   scope: DiffScope,
   refreshKey: string,
   { live = true }: { live?: boolean } = {},
): DiffState {
   const [workspace, setWorkspace] = useState<WorkspaceInfo | null | undefined>(undefined);
   const [diff, setDiff] = useState<Diff | null>(null);
   const [error, setError] = useState<string | null>(null);
   const [tick, setTick] = useState(0);
   /** Bumped by `refresh` only: the status store refreshes on it (not on a change it reported itself). */
   const [manual, setManual] = useState(0);
   /** The range the shown diff is of: another range drops it, so old files never show under a new scope. */
   const range = useRef<string | null>(null);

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
   // The store is shared per Session: many views each bumping its key on a change would refresh it once each.
   const { status, changes } = useGitStatus(api, {
      enabled: live && !!workspace?.repo_root,
      refreshKey: `${refreshKey}:${manual}`,
   });
   useEffect(() => {
      if (changes && live) setTick((t) => t + 1);
   }, [changes, live]);

   // `off` drops a slower earlier response that lands after a later one.
   // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey and tick only retrigger
   useEffect(() => {
      if (!workspace?.repo_root) return;
      let off = false;
      setError(null);
      const key = `${scope.from ?? ""}..${scope.to ?? ""}`;
      if (range.current !== key) {
         range.current = key;
         setDiff(null);
      }
      api.gitDiff(scope.from, scope.to).then(
         (d) => !off && setDiff(d),
         (e) => !off && setError(errText(e)),
      );
      return () => {
         off = true;
      };
   }, [api, workspace, scope.from, scope.to, refreshKey, tick]);

   const files = useMemo(() => (diff ? splitPatch(diff.patch) : []), [diff]);
   return {
      workspace,
      noRepo,
      diff,
      files,
      error,
      status,
      tick,
      refresh: () => {
         setTick((t) => t + 1);
         setManual((m) => m + 1);
      },
   };
}
