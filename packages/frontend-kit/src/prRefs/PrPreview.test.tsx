import type { PrCheck, PrDetails, PrInfo, SessionApi } from "@harness/api";
import { TooltipProvider } from "@harness/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { checksSummary, PrPreview } from "./PrPreview";
import { PrRefProvider, usePrRefs } from "./prRefs";

// Made-up PRs; the PR calls are faked.

const key = { repo: { owner: "acme", name: "widgets" }, number: 7 };
const pr: PrInfo = {
   repo: key.repo,
   number: 7,
   title: "Paint the fence",
   author: "kim",
   state: "open",
   checks: "passing",
   checks_passed: 5,
   checks_total: 5,
   additions: 3,
   deletions: 1,
   changed_files: 1,
   updated_at: "2026-01-01T00:00:00Z",
   url: "https://github.com/acme/widgets/pull/7",
};
const check = (name: string, state: PrCheck["state"]): PrCheck => ({ name, state, url: null });
const details = (checks: PrCheck[]): PrDetails => ({
   body: "",
   base_ref: "main",
   head_ref: "kim/fence",
   review_decision: null,
   reviews: [],
   checks,
   labels: [],
   linked_issues: [],
});

function Preview() {
   const refs = usePrRefs();
   return refs ? <PrPreview refs={refs} prKey={key} url={pr.url} /> : null;
}

const view = (more: PrDetails | null) =>
   render(
      <TooltipProvider>
         <PrRefProvider
            api={
               {
                  prContext: async () => ({ session_repo: null, known_repos: [], me: "kim" }),
                  lookupPrs: async () => [pr],
                  searchPrs: async () => [],
                  prDetails: async () => more,
               } as unknown as SessionApi
            }
         >
            <Preview />
         </PrRefProvider>
      </TooltipProvider>,
   );

describe("checksSummary", () => {
   it("names the worst part; skipped checks do not count", () => {
      expect(checksSummary([check("a", "passed"), check("b", "skipped")]).text).toBe(
         "1 of 1 passed",
      );
      expect(checksSummary([check("a", "passed"), check("b", "pending")]).text).toBe("1 pending");
      expect(
         checksSummary([check("a", "failed"), check("b", "failed"), check("c", "pending")]).text,
      ).toBe("2 failing");
   });

   it("no check ran (all skipped): a muted skipped, not 0 of 0 passed", () => {
      const s = checksSummary([check("a", "skipped"), check("b", "skipped")]);
      expect(s.text).toBe("skipped");
      expect(s.cls).toBe("text-muted-foreground");
   });
});

describe("PrPreview", () => {
   it("all checks passed: Checks stays closed, many passed checks fold into one row", async () => {
      const names = ["a", "b", "c", "d", "e"];
      const { container } = view(details(names.map((n) => check(n, "passed"))));
      await waitFor(() =>
         expect(container.querySelector("[data-checks-summary]")?.textContent).toBe(
            "5 of 5 passed",
         ),
      );
      expect(screen.getByText("Checks").closest("[data-state]")?.getAttribute("data-state")).toBe(
         "closed",
      );
      expect(container.textContent).toContain("No description");
      // No review decision: no review text.
      expect(container.textContent).not.toContain("Review");
      fireEvent.click(screen.getByText("Checks"));
      await waitFor(() => expect(container.textContent).toContain("5 checks passed"));
      expect(container.querySelectorAll("[data-check]")).toHaveLength(0);
   });

   it("shows a skeleton for the details while they load, the PR at once", async () => {
      const { container } = render(
         <TooltipProvider>
            <PrRefProvider
               api={
                  {
                     prContext: async () => ({ session_repo: null, known_repos: [], me: "kim" }),
                     lookupPrs: async () => [pr],
                     searchPrs: async () => [],
                     prDetails: () => new Promise(() => {}),
                  } as unknown as SessionApi
               }
            >
               <Preview />
            </PrRefProvider>
         </TooltipProvider>,
      );
      await waitFor(() => expect(container.textContent).toContain("Paint the fence"));
      expect(container.querySelector('[data-pr-details="loading"]')).not.toBeNull();
   });

   it("a linked issue in another repo names its repo; one in the PR's repo does not", async () => {
      const issue = (owner: string, name: string, number: number, title: string) => ({
         number,
         title,
         url: `https://github.com/${owner}/${name}/issues/${number}`,
         repo: { owner, name },
      });
      const { container } = view({
         ...details([]),
         linked_issues: [
            issue("acme", "widgets", 3, "Fence is loose"),
            issue("acme", "paint", 9, "Paint runs out"),
         ],
      });
      await waitFor(() => expect(container.textContent).toContain("2 linked issues"));
      fireEvent.click(screen.getByText("More details"));
      await waitFor(() => expect(container.textContent).toContain("acme/paint#9Paint runs out"));
      expect(container.textContent).toContain("#3Fence is loose");
      expect(container.textContent).not.toContain("acme/widgets#3");
   });

   it("a missing PR's details say so", async () => {
      const { container } = view(null);
      await waitFor(() => expect(container.textContent).toContain("No details"));
   });
});
