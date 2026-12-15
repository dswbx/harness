import { isLinearUrl, isPrUrl, type PrRefKey, qualify } from "@harness/api";
import { type IssueRefs, useIssueRefs } from "@harness/frontend-kit/issueRefs";
import { type PrRefs, usePrRefs, usePrRefsPending } from "@harness/frontend-kit/prRefs";
import type { LiveLink } from "../doc/link";

/** PR links show the PR while `gh` is signed in (`me`); the View tells the store the same (`CanvasStore.setPrLookup`). */
export const prsOn = (refs: PrRefs | null): refs is PrRefs => !!refs?.me;

export type LiveLinkView =
   | { live: "issue"; issues: IssueRefs; waiting: false }
   | { live: "pr"; prs: PrRefs; prKey: PrRefKey; waiting: false }
   | { live: null; waiting: boolean };

/**
 * How link `url` shows (as `CanvasStore.liveLink`): a Linear issue while Linear is connected, a PR while `gh` is
 * signed in, else a page. `waiting`: the Linear status or the PR context is not read yet and the URL may still show
 * as an issue or a PR (its page is not read meanwhile).
 */
export function useLiveLink(url: string): LiveLinkView {
   const issues = useIssueRefs();
   const prs = usePrRefs();
   const prsPending = usePrRefsPending();
   if (issues?.connected && isLinearUrl(url)) return { live: "issue", issues, waiting: false };
   const prKey = prsOn(prs) && isPrUrl(url) ? qualify(url, prs.ctx) : null;
   if (prKey && prs) return { live: "pr", prs, prKey, waiting: false };
   const waiting = (!!issues && !issues.ready && isLinearUrl(url)) || (prsPending && isPrUrl(url));
   return { live: null, waiting };
}

export type { LiveLink };
