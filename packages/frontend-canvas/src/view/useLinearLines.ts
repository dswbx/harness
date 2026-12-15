import { useIssueRefs } from "@harness/frontend-kit/issueRefs";
import { useEffect, useMemo, useReducer } from "react";
import { type IssueOf, type LinearLine, linearEdges } from "../board/linearLinks";
import type { CanvasDoc } from "../doc/schema";

const NONE: readonly LinearLine[] = [];

/**
 * The Linear relation lines of `doc` (`linearEdges`), from the issue cache only (no lookups: each
 * link asks for its own issue). Drawn again when the cache changes. None while `on` is false or
 * Linear is not connected.
 */
export function useLinearLines(doc: CanvasDoc, on: boolean): readonly LinearLine[] {
   const refs = useIssueRefs();
   const store = on && refs?.connected ? refs.store : null;
   const [tick, bump] = useReducer((n: number) => n + 1, 0);
   useEffect(() => store?.subscribe(bump), [store]);
   // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is a change of the cache
   return useMemo(() => {
      if (!store) return NONE;
      const issueOf: IssueOf = (key) => {
         const e = store.peek(key);
         return e.status === "found" ? e.issue : undefined;
      };
      return linearEdges(doc, issueOf);
   }, [store, doc, tick]);
}
