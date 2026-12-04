import { openBlockers, type TaskSummary } from "@harness/api";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TaskCard } from "./TaskCard";

const task = (id: string, o: Partial<TaskSummary> = {}): TaskSummary => ({
   id,
   title: `Task ${id}`,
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
   ...o,
});

// Made up: t3 waits on t1 (open) and t2 (done), and follows t4.
const list = [
   task("t1", { title: "Buy a tent" }),
   task("t2", { title: "Pick the lake", status: "done" }),
   task("t3", {
      title: "Pack the car",
      excerpt: "Tent, two maps and a pump.",
      priority: "high",
      due: "2026-01-10",
      props: { area: "gear" },
      deps: [
         { id: "t1", kind: "blocks" },
         { id: "t2", kind: "blocks" },
         { id: "t4", kind: "follow_up" },
      ],
   }),
   task("t4", { title: "Book the camp" }),
];
const byId = new Map(list.map((t) => [t.id, t]));

const card = (id: string, o: { detail?: boolean; editable?: boolean } = {}) =>
   render(
      <TaskCard
         taskId={id}
         task={byId.get(id) ?? null}
         detail={o.detail ?? true}
         waitsOn={byId.has(id) ? openBlockers(list, id) : 0}
         onChange={o.editable === false ? undefined : () => {}}
      />,
   ).container;

const state = (c: HTMLElement) => c.querySelector("[data-state]")?.getAttribute("data-state");

afterEach(cleanup);

describe("TaskCard", () => {
   it("an open task: the Graph view's face with a status menu; no id, no props", () => {
      const c = card("t3");
      expect(state(c)).toBe("open");
      expect(c.querySelector('[aria-label="Status: Todo"]')).not.toBeNull();
      expect(c.querySelector('[aria-label="High priority"]')).not.toBeNull();
      expect(c.textContent).toContain("Pack the car");
      expect(c.textContent).toContain("Tent, two maps and a pump.");
      // Only open blockers count: t2 is done, t4 is a follow-up.
      expect(c.textContent).toContain("waits on 1");
      expect(c.textContent).not.toContain("t3");
      expect(c.textContent).not.toContain("gear");
      expect(c.querySelector(".line-through")).toBeNull();
      expect(c.querySelector("[data-state]")?.className).toContain("rounded-lg");
   });

   it("a done task: title struck, the card not dimmed", () => {
      const c = card("t2");
      expect(state(c)).toBe("done");
      expect(c.querySelector(".line-through")?.textContent).toBe("Pick the lake");
      expect(c.querySelector('[data-state="done"]')?.className).not.toContain("opacity");
   });

   it("a low card: no excerpt", () => {
      const c = card("t3", { detail: false });
      expect(c.textContent).toContain("Pack the car");
      expect(c.textContent).not.toContain("Tent, two maps");
   });

   it("a deleted task: the deleted state with its id, dashed", () => {
      const c = card("t39");
      expect(state(c)).toBe("deleted");
      expect(c.textContent).toBe("Deleted task · t39");
      expect(c.querySelector("button")).toBeNull();
      expect(c.querySelector("[data-state]")?.className).toContain("border-dashed");
   });

   it("while the list loads: not deleted", () => {
      const c = render(<TaskCard taskId="t3" task={undefined} />).container;
      expect(state(c)).toBe("loading");
   });

   it("without onChange: no menu, the status icon", () => {
      const c = card("t3", { editable: false });
      expect(c.querySelector("button")).toBeNull();
      expect(c.querySelector('[aria-label="High priority"]')).not.toBeNull();
   });

   it("the footer goes at the end of the card", () => {
      const c = render(
         <TaskCard taskId="t1" task={byId.get("t1")} footer={<span data-footer>+2</span>} />,
      ).container;
      expect(c.querySelector("[data-state] > [data-footer]")).not.toBeNull();
   });
});
