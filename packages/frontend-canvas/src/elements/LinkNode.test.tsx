import {
   createSessionApi,
   HarnessClient,
   type LinearIssue,
   type LinearIssueEntry,
   type LinearStatus,
   type SessionApi,
} from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { IssueRefProvider, type IssueRefsApi } from "@harness/frontend-kit/issueRefs";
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
import { LinkToolbar } from "../view/LinkToolbar";
import { LinkNode } from "./LinkNode";

// A Linear link with the issue cache mocked: made-up issues, and the Linear calls faked.

vi.mock("@xyflow/react", () => ({
   Handle: () => null,
   Position: { Top: "top" },
   NodeResizer: () => null,
   useInternalNode: () => ({
      internals: { positionAbsolute: { x: 0, y: 0 } },
      measured: { width: 200 },
   }),
   useReactFlow: () => ({ flowToScreenPosition: (p: { x: number; y: number }) => p }),
   useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
}));

const issue: LinearIssue = {
   identifier: "ACM-7",
   title: "Fix the widget",
   url: "https://linear.app/acme/issue/ACM-7/fix-the-widget",
   state: { name: "In Progress", type: "started", color: "#f2c94c" },
   priority: 2,
   priority_label: "High",
   assignee: "Kim Lee",
   project: null,
   team: { key: "ACM", name: "Acme" },
   labels: [],
   description: "Fix the widget.",
   updated_at: "2026-01-01T00:00:00Z",
};
const URL_OK = "https://linear.app/acme/issue/ACM-7/fix-the-widget";

const status = (connected: boolean): LinearStatus => ({
   connected,
   source: "keychain",
   workspace: { name: "Acme", url_key: "acme" },
   user: "Kim Lee",
   teams: [{ key: "ACM", name: "Acme" }],
   settings: { prefixes: ["ACM"], issue_context: true, agent_tools: true },
   error: null,
});

const linearApi = (connected: boolean, entry?: LinearIssueEntry): IssueRefsApi =>
   ({
      linearStatus: async () => status(connected),
      lookupIssues: async (keys: string[]) =>
         keys.map((): LinearIssueEntry => entry ?? { status: "found", issue }),
      searchIssues: async () => [issue],
      onLinearChanged: async () => () => {},
   }) as unknown as IssueRefsApi;

let api: SessionApi;
let store: CanvasStore;
let board: Board;

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/trips",
      agentId: "codex",
      frontendId: "canvas",
   });
   api = createSessionApi(mock, sid);
   store = new CanvasStore(api);
   await store.load();
   board = new BoardClass(store);
});

afterEach(() => {
   cleanup();
   board.dispose();
   store.dispose();
});

const addLink = (url: string, display: "card" | "link" = "card"): LinkElement => {
   const el = makeLink(url, { x: 200, y: 100 });
   const link = { ...el, display };
   board.store.apply([{ op: "create", element: link as CanvasElement }]);
   return link;
};

const node = (el: LinkElement) =>
   ({ id: el.id, data: { el }, selected: false }) as unknown as NodeProps<FlowNode>;

const tree = (el: LinkElement, linear: IssueRefsApi, extra?: React.ReactNode) => (
   <TooltipProvider>
      <BoardContext.Provider value={board}>
         <IssueRefProvider api={linear}>
            <BoardTasksContext.Provider value={boardTasks([], async () => {})}>
               <LinkNode {...node(el)} />
               {extra}
            </BoardTasksContext.Provider>
         </IssueRefProvider>
      </BoardContext.Provider>
   </TooltipProvider>
);

describe("a Linear link", () => {
   it("a card shows the live issue, and the page is never read", async () => {
      // The View's bridge (`IssueLookup`) tells the store Linear is connected.
      store.setIssueLookup({ connected: true, peek: () => ({ status: "found", issue }) });
      const el = addLink(URL_OK);
      const { container } = render(tree(el, linearApi(true)));
      await waitFor(() => expect(container.querySelector("[data-linear-card]")).not.toBeNull());
      await waitFor(() => expect(container.textContent).toContain("Fix the widget"));
      expect(container.textContent).toContain("ACM-7");
      expect(container.textContent).toContain("Acme / Acme");
      // The footer: the short URL.
      expect(container.textContent).toContain("linear.app");
      await board.fetchPreview(el.id);
      expect(store.getSnapshot().doc.elements[0]).not.toHaveProperty("preview");
      expect(store.issueOf("ACM-7")).toMatchObject({ status: "found" });
   });

   it("a chip shows state, key and title; a missing issue shows its key and 'No access'", async () => {
      const el = addLink(URL_OK, "link");
      const a = render(tree(el, linearApi(true)));
      await waitFor(() => expect(a.container.textContent).toContain("Fix the widget"));
      expect(a.container.querySelector("[data-issue-chip]")).not.toBeNull();
      a.unmount();
      const b = render(tree(el, linearApi(true, { status: "no_access" })));
      await waitFor(() => expect(b.container.textContent).toContain("No access"));
      expect(b.container.textContent).toContain("ACM-7");
   });

   it("not connected: the page's preview is read and the link card is the old one", async () => {
      const el = addLink(URL_OK);
      const { container } = render(tree(el, linearApi(false)));
      await waitFor(() => expect(store.getSnapshot().doc.elements[0]).toHaveProperty("preview"));
      expect(container.querySelector("[data-linear-card]")).toBeNull();
      expect(container.textContent).not.toContain("Fix the widget");
   });

   it("before the Linear status is read, the page is not read; not connected after: it is", async () => {
      let answer!: (s: LinearStatus) => void;
      const linear = Object.assign(linearApi(false), {
         linearStatus: () => new Promise<LinearStatus>((r) => (answer = r)),
      });
      const fetch = vi.spyOn(board, "fetchPreview");
      const el = addLink(URL_OK);
      render(tree(el, linear));
      await new Promise((r) => setTimeout(r, 20));
      expect(fetch).not.toHaveBeenCalled();
      expect(store.getSnapshot().doc.elements[0]).not.toHaveProperty("preview");
      answer(status(false));
      await waitFor(() => expect(fetch).toHaveBeenCalledWith(el.id));
   });

   it("other links keep the page card", async () => {
      const el = addLink("https://example.test/garden-plans");
      const { container } = render(tree(el, linearApi(true)));
      await waitFor(() => expect(store.getSnapshot().doc.elements[0]).toHaveProperty("preview"));
      expect(container.querySelector("[data-linear-card]")).toBeNull();
   });
});

describe("+N not on board on a Linear link", () => {
   const ref = (k: string) => ({
      identifier: k,
      url: `https://linear.app/acme/issue/${k}/x`,
      title: `Issue ${k}`,
   });
   const related: LinearIssue = {
      ...issue,
      parent: ref("ACM-1"),
      blocked_by: [ref("ACM-2")],
      children: [ref("ACM-3")],
      // Not counted: only what it waits on, and the hierarchy.
      blocks: [ref("ACM-4")],
   };

   it("counts parent, blockers and sub-issues with no link; a click adds them", async () => {
      store.setIssueLookup({ connected: true, peek: () => ({ status: "found", issue: related }) });
      const el = addLink(URL_OK, "link");
      render(tree(el, linearApi(true, { status: "found", issue: related })));
      const button = await screen.findByRole("button", { name: /3 not on board/ });
      expect(button.title).toContain("ACM-1 Issue ACM-1");
      expect(button.title).not.toContain("ACM-4");
      fireEvent.click(button);
      const urls = store
         .getSnapshot()
         .doc.elements.slice(1)
         .map((e) => (e as LinkElement).url);
      expect(urls).toEqual([ref("ACM-1").url, ref("ACM-2").url, ref("ACM-3").url]);
      await waitFor(() =>
         expect(screen.queryByRole("button", { name: /not on board/ })).toBeNull(),
      );
   });
});

describe("the toolbar of a Linear link", () => {
   it("has no Import as task or Show task", async () => {
      const el = addLink(URL_OK);
      board.select([el.id]);
      render(
         <TooltipProvider>
            <BoardContext.Provider value={board}>
               <IssueRefProvider api={linearApi(true)}>
                  <LinkToolbar board={board} layer={document.body} />
               </IssueRefProvider>
            </BoardContext.Provider>
         </TooltipProvider>,
      );
      await screen.findByRole("button", { name: "Open link" });
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole("button", { name: "Import as task" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Show task" })).toBeNull();
   });

   it("Copy link puts the URL on the clipboard", async () => {
      const writeText = vi.fn(async () => {});
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      const el = addLink(URL_OK);
      board.select([el.id]);
      render(
         <TooltipProvider>
            <BoardContext.Provider value={board}>
               <IssueRefProvider api={linearApi(true)}>
                  <LinkToolbar board={board} layer={document.body} />
               </IssueRefProvider>
            </BoardContext.Provider>
         </TooltipProvider>,
      );
      fireEvent.click(await screen.findByRole("button", { name: "Copy link" }));
      expect(writeText).toHaveBeenCalledWith(URL_OK);
      await screen.findByRole("button", { name: "Copied" });
   });
});

describe("the issue preview of a Linear link", () => {
   const ref = (k: string) => ({
      identifier: k,
      url: `https://linear.app/acme/issue/${k}/x`,
      title: `Issue ${k}`,
   });
   const other = (k: string, type: string): LinearIssue => ({
      ...issue,
      ...ref(k),
      state: { name: type === "completed" ? "Done" : "Todo", type, color: "#888888" },
   });
   const main: LinearIssue = {
      ...issue,
      milestone: "Beta",
      estimate: "3 points",
      description: "Paint the **fence** blue.\n\n- buy paint",
      parent: ref("ACM-1"),
      blocked_by: [ref("ACM-2")],
      children: [ref("ACM-3"), ref("ACM-5")],
   };
   const all = [main, other("ACM-1", "started"), other("ACM-2", "unstarted")];
   all.push(other("ACM-3", "completed"), other("ACM-5", "started"));
   const api = {
      linearStatus: async () => status(true),
      lookupIssues: async (keys: string[]) =>
         keys.map((k): LinearIssueEntry => {
            const i = all.find((x) => x.identifier === k);
            return i ? { status: "found", issue: i } : { status: "missing" };
         }),
      searchIssues: async () => all,
      onLinearChanged: async () => () => {},
   } as unknown as IssueRefsApi;

   // The popover hides itself in tests (`hideWhenDetached`: the anchor has no size here), so its
   // buttons have no accessible name: found by label or text.
   const button = (name: string) => {
      const b = [...document.querySelectorAll("button")].find(
         (x) => x.getAttribute("aria-label") === name || x.textContent?.startsWith(name),
      );
      if (!b) throw new Error(`no button ${name}`);
      return b;
   };
   const open = async (display: "card" | "link" = "card") => {
      store.setIssueLookup({ connected: true, peek: () => ({ status: "found", issue: main }) });
      const el = addLink(URL_OK, display);
      const { container } = render(tree(el, api));
      await waitFor(() => expect(container.textContent).toContain("Fix the widget"));
      fireEvent.doubleClick(container.querySelector(".group")!);
      const dialog = await screen.findByRole("dialog", { name: /ACM-7/ });
      await waitFor(() => expect(dialog.textContent).toContain("buy paint"));
      return { el, dialog, container };
   };

   it("double-click opens it with the title and the description as Markdown", async () => {
      const { el, dialog } = await open();
      expect(board.ui.get().issuePreview).toBe(el.id);
      expect(dialog.textContent).toContain("Fix the widget");
      expect(dialog.querySelector("strong")?.textContent).toBe("fence");
      expect(dialog.textContent).toContain("High");
      expect(dialog.textContent).toContain("In Progress");
      expect(dialog.textContent).toContain("Beta");
      expect(dialog.textContent).toContain("3 points");
   });

   it("a chip opens it too", async () => {
      const { dialog } = await open("link");
      expect(dialog.textContent).toContain("Fix the widget");
   });

   it("⌘ double-click does not open it", async () => {
      store.setIssueLookup({ connected: true, peek: () => ({ status: "found", issue: main }) });
      const el = addLink(URL_OK);
      const { container } = render(tree(el, api));
      await waitFor(() => expect(container.textContent).toContain("Fix the widget"));
      fireEvent.doubleClick(container.querySelector(".group")!, { metaKey: true });
      expect(board.ui.get().issuePreview).toBeNull();
      expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
   });

   it("More details is closed at first; open, it lists related issues with on board or + Add", async () => {
      // ACM-3 has a link on the board already.
      board.store.apply([
         { op: "create", element: makeLink(ref("ACM-3").url, { x: 900, y: 900 }) as CanvasElement },
      ]);
      const { el, dialog } = await open();
      const more = button("More details");
      expect(more.getAttribute("aria-expanded")).toBe("false");
      expect(more.textContent).toContain("Parent · 1 blocker · 2 sub-issues");
      expect(dialog.querySelector("[data-section]")).toBeNull();
      fireEvent.click(more);
      await waitFor(() => expect(dialog.querySelector('[data-section="parent"]')).not.toBeNull());
      expect(dialog.querySelector('[data-section="blocked_by"]')!.textContent).toContain("ACM-2");
      const kids = dialog.querySelector('[data-section="children"]')!;
      await waitFor(() => expect(kids.textContent).toContain("1 of 2 done"));
      expect(dialog.querySelector('[data-related="ACM-3"]')!.textContent).toContain("on board");
      expect(() => button("Add ACM-3")).toThrow();
      // "+ Add" places the parent left of the element.
      fireEvent.click(button("Add ACM-1"));
      const added = store
         .getSnapshot()
         .doc.elements.find((e) => e.type === "link" && e.url === ref("ACM-1").url) as LinkElement;
      expect(added).toBeDefined();
      expect(added.x).toBeLessThan(el.x);
      await waitFor(() =>
         expect(dialog.querySelector('[data-related="ACM-1"]')!.textContent).toContain("on board"),
      );
   });

   it("Escape closes it", async () => {
      await open();
      fireEvent.keyDown(document.body, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).toBeNull());
      expect(board.ui.get().issuePreview).toBeNull();
   });

   it("closes when the element is deleted", async () => {
      const { el } = await open();
      board.store.apply([{ op: "delete", ids: [el.id] }]);
      board.dropGone();
      expect(board.ui.get().issuePreview).toBeNull();
   });

   it("closes when the link's URL is no Linear issue's any more", async () => {
      const { el } = await open();
      board.store.apply([{ op: "update", id: el.id, patch: { url: "https://example.com/page" } }]);
      board.dropGone();
      expect(board.ui.get().issuePreview).toBeNull();
   });

   it("clicks and double-clicks in it reach neither the node nor the board", async () => {
      const { el, dialog } = await open();
      board.select([]);
      const title = [...dialog.querySelectorAll("*")].find(
         (n) => n.textContent === "Fix the widget",
      )!;
      fireEvent.click(title);
      fireEvent.doubleClick(title);
      fireEvent.contextMenu(title);
      expect(board.ui.get().selection).toEqual([]);
      expect(board.ui.get().issuePreview).toBe(el.id);
      expect(store.getSnapshot().doc.elements).toHaveLength(1);
   });

   it("opened from the keyboard, the focus moves into it; by mouse it does not", async () => {
      const { el, dialog } = await open();
      expect(dialog.contains(document.activeElement)).toBe(false);
      board.closeIssuePreview();
      await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).toBeNull());
      board.openIssuePreview(el.id, true);
      const again = await screen.findByRole("dialog", { name: /ACM-7/ });
      await waitFor(() => expect(again.contains(document.activeElement)).toBe(true));
   });

   it("the ⋯ menu has Side chat here and Copy link; Side chat here starts one on the element", async () => {
      const { el } = await open();
      fireEvent.keyDown(button("More"), { key: "Enter" });
      const items = await screen.findAllByRole("menuitem", { hidden: true });
      expect(items.map((i) => i.textContent)).toEqual(["Side chat here", "Copy link"]);
      fireEvent.click(items[0]!);
      expect(board.ui.get().side).toEqual({ kind: "draft", anchor: { element: el.id } });
      expect(board.ui.get().issuePreview).toBeNull();
   });
});
