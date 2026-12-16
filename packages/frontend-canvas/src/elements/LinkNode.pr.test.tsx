import {
   createSessionApi,
   HarnessClient,
   type PrDetails,
   type PrInfo,
   type SessionApi,
} from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { PrRefProvider } from "@harness/frontend-kit/prRefs";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { NodeProps } from "@xyflow/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Board, Board as BoardClass, BoardContext } from "../board/board";
import type { FlowNode } from "../board/flow";
import { BoardTasksContext, boardTasks } from "../board/tasks";
import { makeLink } from "../doc/link";
import type { CanvasElement, LinkElement } from "../doc/schema";
import { CanvasStore } from "../store";
import { LinkNode } from "./LinkNode";

// A GitHub PR link with the PR calls faked: made-up PRs.

vi.mock("@xyflow/react", () => ({
   Handle: () => null,
   Position: { Top: "top" },
   NodeResizer: () => null,
}));

const URL_PR = "https://github.com/acme/widgets/pull/42";
const pr: PrInfo = {
   repo: { owner: "acme", name: "widgets" },
   number: 42,
   title: "Make the widget spin",
   author: "kim",
   state: "open",
   checks: "failing",
   checks_passed: 3,
   checks_total: 4,
   additions: 120,
   deletions: 7,
   changed_files: 5,
   updated_at: "2026-01-01T00:00:00Z",
   url: URL_PR,
};
const details: PrDetails = {
   body: "Spins the **widget** faster.",
   base_ref: "main",
   head_ref: "kim/spin",
   review_decision: "approved",
   reviews: [{ author: "lee", state: "approved" }],
   checks: [
      { name: "build", state: "passed", url: null },
      { name: "lint", state: "failed", url: "https://example.test/run/2" },
      { name: "test", state: "passed", url: null },
   ],
   labels: ["ui"],
   linked_issues: [],
};

type Found = PrInfo | null | "never" | "fail";
const prApi = (found: Found = pr, more: PrDetails | null = details) =>
   ({
      prContext: async () => ({ session_repo: null, known_repos: [], me: "kim" }),
      lookupPrs: (refs: unknown[]) =>
         found === "never"
            ? new Promise(() => {})
            : found === "fail"
              ? Promise.reject(new Error("gh: offline"))
              : Promise.resolve(refs.map(() => found)),
      searchPrs: async () => [],
      prDetails: vi.fn(async () => more),
   }) as unknown as SessionApi;

let store: CanvasStore;
let board: Board;

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/trips",
      agentId: "codex",
      frontendId: "canvas",
   });
   store = new CanvasStore(createSessionApi(mock, sid));
   await store.load();
   board = new BoardClass(store);
   // The View's bridge (`PrLookup`) tells the store `gh` is signed in.
   store.setPrLookup(true);
});

afterEach(() => {
   cleanup();
   board.dispose();
   store.dispose();
});

const addLink = (display: "card" | "link" = "card"): LinkElement => {
   const link = { ...makeLink(URL_PR, { x: 200, y: 100 }, "card", "user", "pr"), display };
   board.store.apply([{ op: "create", element: link as CanvasElement }]);
   return link;
};

const node = (el: LinkElement) =>
   ({ id: el.id, data: { el }, selected: false }) as unknown as NodeProps<FlowNode>;

const tree = (el: LinkElement, api: SessionApi) => (
   <TooltipProvider>
      <BoardContext.Provider value={board}>
         <PrRefProvider api={api}>
            <BoardTasksContext.Provider value={boardTasks([], async () => {})}>
               <LinkNode {...node(el)} />
            </BoardTasksContext.Provider>
         </PrRefProvider>
      </BoardContext.Provider>
   </TooltipProvider>
);

describe("a PR link", () => {
   it("a card shows the live PR, and the page is never read", async () => {
      const read = vi.spyOn(store, "linkPreview");
      const el = addLink();
      const { container } = render(tree(el, prApi()));
      await waitFor(() => expect(container.querySelector("[data-pr-card]")).not.toBeNull());
      const text = container.textContent ?? "";
      expect(text).toContain("#42");
      expect(text).toContain("acme/widgets");
      expect(text).toContain("Make the widget spin");
      expect(text).toContain("kim");
      expect(text).toContain("✗ 3/4");
      expect(text).toContain("+120");
      expect(text).toContain("5 files");
      expect(text).toContain("github.com/acme/widgets/pull/42");
      expect(container.querySelector("[data-pr-conflicts]")).toBeNull();
      expect(read).not.toHaveBeenCalled();
   });

   it("a card shows Conflicts, and required checks that have not reported as pending", async () => {
      const waiting: PrInfo = {
         ...pr,
         checks: "pending",
         checks_passed: 0,
         checks_total: 5,
         mergeable: "conflicting",
         merge_state: "dirty",
      };
      const { container } = render(tree(addLink(), prApi(waiting)));
      await waitFor(() => expect(container.querySelector("[data-pr-card]")).not.toBeNull());
      expect(container.querySelector("[data-pr-conflicts]")?.textContent).toBe("Conflicts");
      expect(container.textContent).toContain("○ 0/5");
   });

   it("shows the ref and a skeleton while the PR loads", async () => {
      const el = addLink();
      const { container } = render(tree(el, prApi("never")));
      await waitFor(() =>
         expect(container.querySelector('[data-pr-link-card="loading"]')?.textContent).toBe(
            "acme/widgets#42",
         ),
      );
   });

   it("a missing PR shows its ref with No access", async () => {
      const el = addLink();
      const { container } = render(tree(el, prApi(null)));
      await waitFor(() => expect(container.textContent).toContain("No access"));
      expect(container.textContent).toContain("acme/widgets#42");
   });

   it("a PR that cannot be looked up shows No access too", async () => {
      const el = addLink();
      const { container } = render(tree(el, prApi("fail")));
      await waitFor(() => expect(container.textContent).toContain("No access"));
   });

   it("a chip shows the bare PR chip", async () => {
      const el = addLink("link");
      const { container } = render(tree(el, prApi()));
      await waitFor(() =>
         expect(container.querySelector("[data-pr-chip]")?.textContent).toContain(
            "Make the widget spin",
         ),
      );
      expect(container.querySelector("a")).toBeNull();
   });

   it("without gh it stays a page link", async () => {
      store.setPrLookup(false);
      const el = addLink();
      const api = {
         ...prApi(),
         prContext: async () => ({ session_repo: null, known_repos: [], me: null }),
      } as unknown as SessionApi;
      const { container } = render(tree(el, api));
      await waitFor(() => expect(board.ui.get().fetching).toEqual([]));
      expect(container.querySelector("[data-pr-link-card]")).toBeNull();
   });
});

describe("the PR preview", () => {
   const open = async () => {
      const api = prApi();
      const el = addLink();
      const { container } = render(tree(el, api));
      await waitFor(() => expect(container.textContent).toContain("Make the widget spin"));
      fireEvent.doubleClick(container.querySelector(".group")!);
      const dialog = await screen.findByRole("dialog", { name: /acme\/widgets#42/, hidden: true });
      await waitFor(() => expect(dialog.textContent).toContain("Spins the"));
      return { el, dialog, api };
   };

   it("double-click opens it: title, meta, branches, the description as Markdown", async () => {
      const { el, dialog, api } = await open();
      expect(board.ui.get().issuePreview).toBe(el.id);
      expect(api.prDetails).toHaveBeenCalledWith({ repo: pr.repo, number: 42 });
      const text = dialog.textContent ?? "";
      expect(text).toContain("Make the widget spin");
      expect(text).toContain("Checks failing");
      expect(text).toContain("Approved");
      expect(text).toContain("main");
      expect(text).toContain("kim/spin");
      expect(dialog.querySelector("strong")?.textContent).toBe("widget");
   });

   it("⌘ double-click does not open it", async () => {
      const el = addLink();
      const { container } = render(tree(el, prApi()));
      await waitFor(() => expect(container.textContent).toContain("Make the widget spin"));
      fireEvent.doubleClick(container.querySelector(".group")!, { metaKey: true });
      expect(board.ui.get().issuePreview).toBeNull();
   });

   it("More details: closed at first with a failed check; open: the checks summary, failed first", async () => {
      const { dialog } = await open();
      expect(dialog.querySelector("[data-pr-more]")?.getAttribute("data-state")).toBe("closed");
      fireEvent.click(screen.getByText("More details"));
      await waitFor(() =>
         expect(dialog.querySelector("[data-checks-summary]")?.textContent).toBe("1 failing"),
      );
      const rows = [...dialog.querySelectorAll("[data-check]")].map((r) => r.textContent);
      expect(rows).toEqual(["lint", "build", "test"]);
   });
});
