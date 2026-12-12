import type { DiffElement } from "./schema";

/** What a diff element shows, in words: its scope, or its commit's short sha and subject. */
export function diffLabel(el: Pick<DiffElement, "scope" | "sha" | "title">): string {
   if (el.scope === "all") return "All changes";
   if (el.scope === "commit") return el.title || (el.sha ? el.sha.slice(0, 7) : "Commit");
   return "Uncommitted changes";
}
