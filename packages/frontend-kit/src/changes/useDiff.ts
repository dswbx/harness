import {
   type Diff,
   type DiffScope,
   errText,
   type SessionApi,
   useGitStatus,
   type WorkspaceInfo,
} from "@harness/api";
import { useEffect, useMemo, useState } from "react";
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

/** The data part of a diff view: Workspace, git status polling, the diff of `scope` split per file. */
export function useDiff(
   api: Pick<SessionApi, "sessionId" | "workspace" | "gitStatus" | "gitDiff">,
   scope: DiffScope,
   refreshKey: string,
): DiffState {
   const [workspace, setWorkspace] = useState<WorkspaceInfo | null | undefined>(undefined);
   const [diff, setDiff] = useState<Diff | null>(null);
   const [error, setError] = useState<string | null>(null);
   const [tick, setTick] = useState(0);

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
   return {
      workspace,
      noRepo,
      diff,
      files,
      error,
      status,
      tick,
      refresh: () => setTick((t) => t + 1),
   };
}
