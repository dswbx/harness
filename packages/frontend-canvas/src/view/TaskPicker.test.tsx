import type { TaskStatus, TaskSummary } from "@harness/api";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pickerOrder, TaskPicker } from "./TaskPicker";

const task = (id: string, title: string, status: TaskStatus = "todo"): TaskSummary => ({
   id,
   title,
   has_body: false,
   excerpt: "",
   status,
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
const list = [
   task("t1", "Buy a tent"),
   task("t2", "Pick the lake", "done"),
   task("t3", "Book the ferry"),
   task("t12", "Pack the stove"),
];

afterEach(cleanup);

const show = (onBoard: string[] = []) => {
   const onCreate = vi.fn();
   const onAdd = vi.fn();
   render(<TaskPicker tasks={list} onBoard={new Set(onBoard)} onCreate={onCreate} onAdd={onAdd} />);
   return { onCreate, onAdd };
};
const rows = () => screen.getAllByRole("option");

describe("TaskPicker", () => {
   it("New task: Enter or Create makes the task with the trimmed title; an empty title does nothing", () => {
      const { onCreate } = show();
      const field = screen.getByLabelText("New task");
      expect(document.activeElement).toBe(field);
      fireEvent.keyDown(field, { key: "Enter" });
      expect(onCreate).not.toHaveBeenCalled();
      fireEvent.change(field, { target: { value: "  Rent a canoe " } });
      fireEvent.keyDown(field, { key: "Enter" });
      expect(onCreate).toHaveBeenCalledWith("Rent a canoe");
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
      expect(onCreate).toHaveBeenCalledTimes(2);
   });

   it("Add existing: open tasks first, newest first; search by title or id; a pick adds it", () => {
      const { onAdd } = show();
      expect(rows().map((r) => r.getAttribute("data-value"))).toEqual(["t12", "t3", "t1", "t2"]);
      const search = screen.getByLabelText("Search tasks");
      fireEvent.change(search, { target: { value: "ferry" } });
      expect(rows().map((r) => r.textContent)).toEqual(["t3Book the ferry"]);
      fireEvent.change(search, { target: { value: "t12" } });
      expect(rows()[0]?.getAttribute("data-value")).toBe("t12");
      fireEvent.keyDown(search, { key: "Enter" });
      expect(onAdd).toHaveBeenCalledWith("t12");
      fireEvent.click(rows()[0]!);
      expect(onAdd).toHaveBeenCalledTimes(2);
   });

   it("marks tasks on the board; picking one still calls onAdd (the board selects its card)", () => {
      const { onAdd } = show(["t3"]);
      const row = rows().find((r) => r.getAttribute("data-value") === "t3")!;
      expect(within(row).getByText("on board")).toBeTruthy();
      expect(rows().filter((r) => r.textContent?.includes("on board"))).toHaveLength(1);
      fireEvent.click(row);
      expect(onAdd).toHaveBeenCalledWith("t3");
   });

   it("orders open tasks before closed ones, newest first", () => {
      expect(pickerOrder(list).map((t) => t.id)).toEqual(["t12", "t3", "t1", "t2"]);
   });
});
