import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LentTaskDetail } from "./LentTaskDetail";

afterEach(cleanup);

describe("LentTaskDetail", () => {
   it("shows the task with the host's links and Add to board", async () => {
      const api = new HarnessClient(new MockTransport([], [])).sessionApi("mock-1");
      const onOpenTasks = vi.fn();
      const onPlaceTask = vi.fn();
      render(
         <TooltipProvider>
            <LentTaskDetail
               api={api}
               id="t14"
               onOpen={vi.fn()}
               onClose={vi.fn()}
               onOpenTasks={onOpenTasks}
               onPlaceTask={onPlaceTask}
               placed={new Set(["t14"])}
            />
         </TooltipProvider>,
      );
      await waitFor(() => screen.getByRole("textbox", { name: "Task title" }));
      fireEvent.click(screen.getByRole("button", { name: "Open in All tasks" }));
      expect(onOpenTasks).toHaveBeenCalledWith("t14");
      const blockedBy = await waitFor(() => screen.getByRole("region", { name: "Blocked by" }));
      fireEvent.click(within(blockedBy).getByRole("button", { name: "Add t13 to board" }));
      expect(onPlaceTask).toHaveBeenCalledWith("t13");
   });
});
