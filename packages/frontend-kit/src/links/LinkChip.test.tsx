import type { PrInfo, SessionApi } from "@harness/api";
import { TooltipProvider } from "@harness/ui";
import { cleanup, render, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { InlineMarkdown } from "../markdown/InlineMarkdown";
import { Markdown } from "../markdown/Markdown";
import { PrRefProvider } from "../prRefs/prRefs";

afterEach(cleanup);

const repo = { owner: "acme", name: "widgets" };
const pr = (number: number): PrInfo => ({
   repo,
   number,
   title: `PR ${number}`,
   author: "me",
   state: "open",
   checks: "none",
   checks_passed: 0,
   checks_total: 0,
   additions: 1,
   deletions: 1,
   changed_files: 1,
   updated_at: "2026-01-01T00:00:00Z",
   url: `https://github.com/acme/widgets/pull/${number}`,
});
const api = {
   prContext: async () => ({ session_repo: repo, known_repos: [], me: null }),
   lookupPrs: async (refs: { number: number }[]) => refs.map((r) => pr(r.number)),
   searchPrs: async () => [],
} as unknown as SessionApi;

const view = (text: string, withPrs = true) =>
   render(
      <TooltipProvider>
         {withPrs ? (
            <PrRefProvider api={api}>
               <Markdown>{text}</Markdown>
            </PrRefProvider>
         ) : (
            <Markdown>{text}</Markdown>
         )}
      </TooltipProvider>,
   );
const linkChips = (c: HTMLElement) => [
   ...c.querySelectorAll<HTMLAnchorElement>("a[data-link-chip]"),
];
/** PR chips: links marked `data-not-typeset` that are no link chips. */
const prChips = (c: HTMLElement) => [
   ...c.querySelectorAll<HTMLAnchorElement>("a[data-not-typeset]:not([data-link-chip])"),
];

describe("link chips in messages", () => {
   it("a bare URL is a link chip: short text, exact href, new tab", () => {
      const { container } = view("See https://www.example.com/docs/a?b=1#top and <https://x.dev>.");
      const [a, b] = linkChips(container);
      expect(a!.textContent).toBe("example.com/docs/a?b=1");
      expect(a!.getAttribute("href")).toBe("https://www.example.com/docs/a?b=1#top");
      expect(a!.target).toBe("_blank");
      expect(a!.rel).toBe("noreferrer");
      expect(a!.querySelector("svg")).not.toBeNull();
      expect(b!.textContent).toBe("x.dev");
   });

   it("a named link stays a link", () => {
      const { container } = view("[the docs](https://example.com/docs)");
      expect(linkChips(container)).toHaveLength(0);
      const a = container.querySelector("a")!;
      expect(a.textContent).toBe("the docs");
      expect(a.hasAttribute("data-not-typeset")).toBe(false);
   });

   it("a PR URL is a PR chip, not a link chip", async () => {
      const { container } = view("Done: https://github.com/acme/widgets/pull/28");
      await waitFor(() => expect(prChips(container)).toHaveLength(1));
      expect(linkChips(container)).toHaveLength(0);
      expect(prChips(container)[0]!.textContent).toBe("#28");
   });

   it("a PR commit URL is a PR chip with the short sha, linking to the exact URL", async () => {
      const url = "https://github.com/acme/widgets/pull/28/commits/4459fa2c0ffee";
      const { container } = view(
         `See ${url} and https://github.com/acme/widgets/pull/28#issuecomment-5`,
      );
      await waitFor(() => expect(prChips(container)).toHaveLength(2));
      const [commit, comment] = prChips(container);
      expect(commit!.textContent).toBe("#28 · 4459fa2");
      expect(commit!.getAttribute("href")).toBe(url);
      expect(comment!.textContent).toBe("#28 · comment");
      expect(comment!.getAttribute("href")).toBe(
         "https://github.com/acme/widgets/pull/28#issuecomment-5",
      );
   });

   it("without PR chips, a PR URL is a link chip", () => {
      const { container } = view("https://github.com/acme/widgets/pull/28/files", false);
      expect(linkChips(container).map((a) => a.textContent)).toEqual([
         "github.com/acme/widgets/pull/28/files",
      ]);
   });
});

describe("link chips in InlineMarkdown", () => {
   const html = (text: string, variant?: "rich" | "quiet") =>
      renderToStaticMarkup(
         <TooltipProvider>
            <InlineMarkdown variant={variant}>{text}</InlineMarkdown>
         </TooltipProvider>,
      );
   it("rich: a bare URL is a link chip; a named link stays a link", () => {
      expect(html("see https://example.com/a")).toContain("data-link-chip");
      expect(html("see [docs](https://example.com/a)")).not.toContain("data-link-chip");
   });
   it("quiet: no chips", () => {
      expect(html("see https://example.com/a", "quiet")).not.toContain("data-link-chip");
   });
});
