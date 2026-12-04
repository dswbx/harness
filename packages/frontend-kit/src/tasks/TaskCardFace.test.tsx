import type { TaskSummary } from "@harness/api";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { lineTone, toneStyle } from "./lineTone";
import { TaskCardFace } from "./TaskCardFace";

const task = (o: Partial<TaskSummary> = {}): TaskSummary => ({
   id: "t1",
   title: "Pack the car",
   has_body: false,
   excerpt: "Tent, two maps and a pump.",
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

const face = (t: TaskSummary, o: { detail?: boolean; waitsOn?: number } = {}) =>
   render(
      <TaskCardFace
         task={t}
         waitsOn={o.waitsOn ?? 0}
         detail={o.detail ?? false}
         today="2026-01-05"
         data-card
      />,
   ).container.querySelector<HTMLElement>("[data-card]")!;

afterEach(cleanup);

describe("TaskCardFace", () => {
   it("no meta: the status label", () => {
      const c = face(task());
      expect(c.textContent).toBe("Pack the carTodo");
      expect(c.className).toContain("bg-card");
   });

   it("meta: waits on, priority and due instead of the status label", () => {
      const c = face(task({ priority: "high", due: "2026-01-10" }), { waitsOn: 2 });
      expect(c.textContent).toContain("waits on 2");
      expect(c.querySelector('[aria-label="High priority"]')).not.toBeNull();
      expect(c.textContent).not.toContain("Todo");
   });

   it("the excerpt only with detail", () => {
      expect(face(task()).textContent).not.toContain("Tent, two maps");
      cleanup();
      expect(face(task(), { detail: true }).textContent).toContain("Tent, two maps");
   });

   it("a task not open: the title struck", () => {
      const c = face(task({ status: "done" }));
      expect(c.querySelector(".line-through")?.textContent).toBe("Pack the car");
      cleanup();
      expect(face(task()).querySelector(".line-through")).toBeNull();
   });

   it("outside: dashed, Other session and the Session title", () => {
      const c = render(
         <TaskCardFace
            task={task()}
            waitsOn={0}
            detail={false}
            today="2026-01-05"
            outside
            session="Trip"
            data-card
         />,
      ).container.querySelector<HTMLElement>("[data-card]")!;
      expect(c.className).toContain("border-dashed");
      expect(c.textContent).toContain("Other session");
      expect(c.textContent).toContain("Trip");
   });

   it("icon and renderTitle replace the status icon and the title element", () => {
      const c = render(
         <TaskCardFace
            task={task()}
            waitsOn={0}
            detail={false}
            today="2026-01-05"
            icon={<i data-icon />}
            renderTitle={(t) => (
               <button type="button" className={t.className}>
                  {t.children}
               </button>
            )}
         />,
      ).container;
      expect(c.querySelector("[data-icon]")).not.toBeNull();
      expect(c.querySelector("button")?.textContent).toBe("Pack the car");
   });
});

describe("lineTone", () => {
   it("the status color of the task waited on, gray without one, parent for parent lines", () => {
      expect(lineTone("blocks", task({ status: "done" }))).toBe("done");
      expect(lineTone("follow_up", task({ status: "todo" }))).toBe("gray");
      expect(lineTone("blocks", undefined)).toBe("gray");
      expect(lineTone("parent", task({ status: "done" }))).toBe("parent");
   });

   it("a status tone is mixed down at rest, full when lit", () => {
      expect(toneStyle("done", false).paint).toContain("color-mix");
      expect(toneStyle("done", true).paint).toBeUndefined();
      expect(toneStyle("gray", true).className).toBe("text-foreground");
   });
});
