import type { LinearIssue } from "@harness/api";
import { Tooltip } from "@harness/ui";
import { FileText, X } from "lucide-react";
import { useEffect, useMemo, useReducer } from "react";
import type { IssueRefs } from "./issueRefs";

/**
 * The found issues of `keys` (the prompt's issue chips), in order, kept current with the store. Empty without refs,
 * when Linear is not connected, or with the issue context setting off.
 */
export function useContextIssues(refs: IssueRefs | null, keys: readonly string[]): LinearIssue[] {
   const on = !!refs?.connected && refs.status?.settings.issue_context !== false;
   const store = on ? refs.store : null;
   const [tick, bump] = useReducer((n: number) => n + 1, 0);
   useEffect(() => store?.subscribe(bump), [store]);
   const joined = keys.join("\n");
   // biome-ignore lint/correctness/useExhaustiveDependencies: `joined` stands for `keys`; `tick` is when the store changed.
   return useMemo(
      () =>
         store
            ? keys.flatMap((k) => {
                 const e = store.peek(k);
                 return e.status === "found" ? [e.issue] : [];
              })
            : [],
      [store, joined, tick],
   );
}

/** The issue context waiting in the prompt box: sent with the message as `linear-issues.md` unless removed. */
export function IssueContextChip({
   issues,
   onRemove,
}: {
   issues: LinearIssue[];
   onRemove: () => void;
}) {
   const keys = issues.map((i) => i.identifier).join(", ");
   return (
      <div className="flex items-center gap-1.5 pb-2" aria-label="Issue context">
         <Tooltip
            content="The issues' details go to the Agent with this message (linear-issues.md)."
            className="max-w-72"
         >
            <span className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md border bg-muted py-1 pl-1.5 pr-1 text-xs">
               <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
               <span className="truncate">Issue context: {keys}</span>
               <button
                  type="button"
                  className="shrink-0 rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                  aria-label="Don't send issue context"
                  onClick={onRemove}
               >
                  <X className="size-3" />
               </button>
            </span>
         </Tooltip>
      </div>
   );
}
