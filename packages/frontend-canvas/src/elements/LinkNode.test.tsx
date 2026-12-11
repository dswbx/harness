import {
   createSessionApi,
   HarnessClient,
   type LinearIssue,
   type LinearIssueEntry,
   type LinearStatus,
   type SessionApi,
   type TaskSummary,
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
   NodeToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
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

const linkedTask = {
   id: "t5",
   title: "Fix the widget",
   has_body: false,
   excerpt: "",
   status: "todo",
   priority: "none",
   due: null,
   upstream: { url: issue.url, id: "ACM-7", title: "Fix the widget" },
   parent_id: null,
   order: 0,
   origin_session_id: null,
   origin_title: null,
   sessions: [],
   assets: [],
   created_ms: 1,
   updated_ms: 1,
   deps: [],
   props: {},
} as unknown as TaskSummary;

describe("Import as task", () => {
   const withTasks = (list: readonly TaskSummary[] = []) =>
      render(
         <TooltipProvider>
            <BoardContext.Provider value={board}>
               <IssueRefProvider
                  api={Object.assign(linearApi(true), {
                     taskStore: api.taskStore,
                     createTask: api.createTask,
                  })}
               >
                  <BoardTasksContext.Provider value={boardTasks(list, async () => {})}>
                     <LinkToolbar board={board} />
                  </BoardTasksContext.Provider>
               </IssueRefProvider>
            </BoardContext.Provider>
         </TooltipProvider>,
      );

   it("makes the Task and puts its card right of the link, as one undo step", async () => {
      const el = addLink(URL_OK);
      board.select([el.id]);
      withTasks();
      const create = vi.spyOn(api, "createTask");
      fireEvent.click(await screen.findByRole("button", { name: "Import as task" }));
      await waitFor(() =>
         expect(store.getSnapshot().doc.elements.some((e) => e.type === "task")).toBe(true),
      );
      const arg = create.mock.calls[0]![0];
      expect(arg.title).toContain("Fix the widget");
      expect(arg.upstream?.url).toBe(issue.url);
      const card = store.getSnapshot().doc.elements.find((e) => e.type === "task")!;
      expect(card.x).toBeGreaterThanOrEqual(el.x + el.w);
      expect(board.ui.get().selection).toEqual([card.id]);
      board.undo();
      expect(store.getSnapshot().doc.elements.map((e) => e.type)).toEqual(["link"]);
   });

   it("a second import while the first is in flight makes no second Task", async () => {
      const el = addLink(URL_OK);
      let done!: () => void;
      const gate = new Promise<void>((r) => (done = r));
      const real = api.createTask;
      const create = vi.spyOn(api, "createTask").mockImplementation(async (t) => {
         await gate;
         return real(t);
      });
      const a = board.importIssueTask(el.id, issue);
      const b = board.importIssueTask(el.id, issue);
      done();
      await Promise.all([a, b]);
      expect(create).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot().doc.elements.filter((e) => e.type === "task")).toHaveLength(1);
   });

   it("no import button while the task list loads", async () => {
      const el = addLink(URL_OK);
      board.select([el.id]);
      render(
         <TooltipProvider>
            <BoardContext.Provider value={board}>
               <IssueRefProvider
                  api={Object.assign(linearApi(true), {
                     taskStore: api.taskStore,
                     createTask: api.createTask,
                  })}
               >
                  <BoardTasksContext.Provider value={boardTasks(null, async () => {})}>
                     <LinkToolbar board={board} />
                  </BoardTasksContext.Provider>
               </IssueRefProvider>
            </BoardContext.Provider>
         </TooltipProvider>,
      );
      await screen.findByRole("button", { name: "Open link" });
      await new Promise((r) => setTimeout(r, 150));
      expect(screen.queryByRole("button", { name: "Import as task" })).toBeNull();
   });

   it("a Task that links the issue: the button reads Show task and places its card", async () => {
      const el = addLink(URL_OK);
      board.select([el.id]);
      withTasks([linkedTask]);
      fireEvent.click(await screen.findByRole("button", { name: "Show task" }));
      const card = store.getSnapshot().doc.elements.find((e) => e.type === "task");
      expect(card).toMatchObject({ taskId: "t5" });
      expect(card!.x).toBeGreaterThanOrEqual(el.x + el.w);
      expect(board.ui.get().selection).toEqual([card!.id]);
   });
});
