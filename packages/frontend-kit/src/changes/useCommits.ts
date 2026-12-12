import type { Commit, GitSource } from "@harness/api";
import { useEffect, useState } from "react";

/** The commits (newest first) of a Session or folder; reloads when `refreshKey` changes. Empty on error. */
export function useCommits(api: Pick<GitSource, "gitLog">, refreshKey?: string | number): Commit[] {
   const [commits, setCommits] = useState<Commit[]>([]);
   useEffect(() => {
      let off = false;
      api.gitLog().then(
         (c) => !off && setCommits(c),
         () => !off && setCommits([]),
      );
      return () => {
         off = true;
      };
   }, [api, refreshKey]);
   return commits;
}
