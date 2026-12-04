import {
   createSessionApi,
   HarnessClient,
   type SessionApi,
   type TaskDetailProps,
   type TaskSummary,
} from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Board, BoardContext } from "../board/board";
import { BoardTasksContext, boardTasks } from "../board/tasks";
import { makeTaskCard } from "../doc/make";
import { CanvasStore } from "../store";
import { type TaskHost, TaskSide } from "./TaskSide";

const task = (id: string, title: string): TaskSummary => ({
   id,
   title,
   has_body: false,
   excerpt: "",
   status: "todo",
   priority: "none",
   due: null,
   upstream: null,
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
});

// Made up.
const list = [task("t1", "Buy a tent"), task("t2", "Pick the lake")];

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
   board = new Board(store);
});

afterEach(() => {
   cleanup();
   board.dispose();
   store.dispose();
});

const tree = (host: TaskHost, tasks: readonly TaskSummary[] | null = list) => (
   <TooltipProvider>
      <BoardContext.Provider value={board}>
         <BoardTasksContext.Provider value={boardTasks(tasks, () => Promise.resolve())}>
            <TaskSide api={api} host={host} />
         </BoardTasksContext.Provider>
      </BoardContext.Provider>
   </TooltipProvider>
);
const show = (host: TaskHost, tasks: readonly TaskSummary[] | null = list) =>
   render(tree(host, tasks));

describe("TaskSide", () => {
   it("shows nothing while no task is open", () => {
      show({});
      expect(screen.queryByRole("region", { name: "Task" })).toBeNull();
   });

   it("without a lent TaskDetail: title, status, priority and Open in All tasks", () => {
      const onOpenTasks = vi.fn();
      board.openTask("t1");
      show({ onOpenTasks });
      expect(screen.getByRole("region", { name: "Task" }).textContent).toContain("Buy a tent");
      expect(screen.getByText("Status")).toBeTruthy();
      expect(screen.getByText("Priority")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /Open in All tasks/ }));
      expect(onOpenTasks).toHaveBeenCalledWith("t1");
      fireEvent.click(screen.getByRole("button", { name: "Close task" }));
      expect(board.ui.get().side).toBeNull();
   });

   it("gives the lent TaskDetail the host links, and Add to board only when the open task has a card", () => {
      const seen: TaskDetailProps[] = [];
      const TaskDetail = (p: TaskDetailProps) => {
         seen.push(p);
         return <div>lent {p.id}</div>;
      };
      const onOpenSession = vi.fn();
      board.openTask("t1");
      const { rerender } = show({ TaskDetail, onOpenSession });
      expect(screen.getByText("lent t1")).toBeTruthy();
      expect(seen.at(-1)?.onOpenSession).toBe(onOpenSession);
      expect(seen.at(-1)?.onPlaceTask).toBeUndefined();

      act(() => void board.apply([{ op: "create", element: makeTaskCard("t1", 0, 0) }]));
      rerender(tree({ TaskDetail, onOpenSession }));
      const last = seen.at(-1)!;
      expect(last.placed?.has("t1")).toBe(true);
      expect(last.onPlaceTask).toBeDefined();
      // Another task from the panel (a dependency, the parent) shows in its place.
      act(() => last.onOpen("t2"));
      expect(screen.getByText("lent t2")).toBeTruthy();
   });

   it("closes once the open task is deleted", () => {
      board.openTask("t9");
      show({});
      expect(board.ui.get().side).toBeNull();
      expect(screen.queryByRole("region", { name: "Task" })).toBeNull();
   });

   it("Escape inside the panel closes it, unless a menu or field in it took the Escape", () => {
      const TaskDetail = () => (
         <div>
            <input aria-label="Field" />
            <input
               aria-label="Own Escape"
               onKeyDown={(e) => {
                  if (e.key === "Escape") e.preventDefault();
               }}
            />
         </div>
      );
      board.openTask("t1");
      show({ TaskDetail });
      fireEvent.keyDown(screen.getByLabelText("Own Escape"), { key: "Escape" });
      expect(board.ui.get().side).toEqual({ kind: "task", id: "t1" });
      fireEvent.keyDown(screen.getByLabelText("Field"), { key: "a" });
      expect(board.ui.get().side).toEqual({ kind: "task", id: "t1" });
      fireEvent.keyDown(screen.getByLabelText("Field"), { key: "Escape" });
      expect(board.ui.get().side).toBeNull();
   });

   it("stays open while the task list loads", () => {
      board.openTask("t1");
      show({}, null);
      expect(board.ui.get().side).toEqual({ kind: "task", id: "t1" });
   });
});
