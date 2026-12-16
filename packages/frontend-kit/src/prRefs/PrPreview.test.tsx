import type { PrCheck, PrDetails, PrInfo, SessionApi } from "@harness/api";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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

const view = (more: PrDetails | null, info: PrInfo = pr) =>
   render(
      <TooltipProvider>
         <PrRefProvider
            api={
               {
                  prContext: async () => ({ session_repo: null, known_repos: [], me: "kim" }),
                  lookupPrs: async () => [info],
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

   it("required checks that have not reported: expected, never a bare skipped", () => {
      const expected = { ...check("test", "expected"), required: true };
      expect(checksSummary([expected, expected, check("docs", "skipped")]).text).toBe(
         "2 expected · 1 skipped",
      );
      expect(checksSummary([check("a", "pending"), expected]).text).toBe("1 pending · 1 expected");
      expect(checksSummary([check("a", "failed"), expected]).text).toBe("1 failing");
   });

   it("no check ran (all skipped): a muted skipped, not 0 of 0 passed", () => {
      const s = checksSummary([check("a", "skipped"), check("b", "skipped")]);
      expect(s.text).toBe("skipped");
      expect(s.cls).toBe("text-muted-foreground");
   });
});

describe("PrPreview", () => {
   afterEach(cleanup);

   const more = (c: HTMLElement) => c.querySelector("[data-pr-more]")?.getAttribute("data-state");

   it("all checks passed: one More details, closed; many passed checks fold into one row", async () => {
      const names = ["a", "b", "c", "d", "e"];
      const { container } = view({
         ...details(names.map((n) => check(n, "passed"))),
         reviews: [{ author: "lee", state: "approved" }],
         labels: ["paint"],
      });
      await waitFor(() =>
         expect(container.querySelector("[data-more-summary]")?.textContent).toBe(
            "5 of 5 passed · 1 reviewer · 1 label",
         ),
      );
      expect(more(container)).toBe("closed");
      expect(screen.getAllByText("More details")).toHaveLength(1);
      expect(container.textContent).toContain("No description");
      // No review decision: no review text.
      expect(container.textContent).not.toContain("Review");
      fireEvent.click(screen.getByText("More details"));
      await waitFor(() => expect(container.textContent).toContain("5 checks passed"));
      expect(container.querySelector("[data-checks-summary]")?.textContent).toBe("5 of 5 passed");
      expect(screen.getByText("Checks")).toBeTruthy();
      expect(container.querySelectorAll("[data-check]")).toHaveLength(0);
   });

   it("a failed check: More details stays closed, its summary says failing", async () => {
      const { container } = view(details([check("a", "failed"), check("b", "passed")]));
      await waitFor(() =>
         expect(container.querySelector("[data-more-summary]")?.textContent).toContain("1 failing"),
      );
      expect(more(container)).toBe("closed");
      fireEvent.click(screen.getByText("More details"));
      await waitFor(() =>
         expect(container.querySelector("[data-checks-summary]")?.textContent).toBe("1 failing"),
      );
   });

   it("conflicts: Has conflicts in the meta line, More details closed", async () => {
      const { container } = view(details([check("a", "passed")]), {
         ...pr,
         mergeable: "conflicting",
         merge_state: "behind",
      });
      await waitFor(() => expect(container.querySelector("[data-pr-conflicts]")).toBeTruthy());
      expect(more(container)).toBe("closed");
      expect(container.querySelector("[data-pr-conflicts]")?.textContent).toBe("Has conflicts");
      expect(container.textContent).toContain("Behind base");
   });

   it("a merged PR shows no conflicts", async () => {
      const { container } = view(details([check("a", "passed")]), {
         ...pr,
         state: "merged",
         mergeable: "conflicting",
      });
      await waitFor(() => expect(more(container)).toBe("closed"));
      expect(container.querySelector("[data-pr-conflicts]")).toBeNull();
   });

   it("expected required checks show before the skipped ones, marked Required", async () => {
      const expected = (name: string): PrCheck => ({ ...check(name, "expected"), required: true });
      const { container } = view(
         details([check("docs", "skipped"), expected("test"), expected("lint")]),
      );
      await waitFor(() =>
         expect(container.querySelector("[data-more-summary]")?.textContent).toBe(
            "2 expected · 1 skipped",
         ),
      );
      expect(more(container)).toBe("closed");
      fireEvent.click(screen.getByText("More details"));
      await waitFor(() => expect(container.querySelectorAll("[data-check]")).toHaveLength(3));
      const rows = [...container.querySelectorAll("[data-check]")].map(
         (e) => `${e.getAttribute("data-check")}:${e.textContent}`,
      );
      expect(rows).toEqual(["expected:test", "expected:lint", "skipped:docs"]);
      expect(container.querySelectorAll("[data-check-required]")).toHaveLength(2);
      expect(screen.getAllByText("Expected")).toHaveLength(2);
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
