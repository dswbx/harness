import type { SessionSummary } from "@harness/api";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionList } from "./SessionList";

const DAY = 86_400_000;
const session = (id: string, ageDays: number, over: Partial<SessionSummary> = {}): SessionSummary =>
   ({
      id,
      title: `Task ${id}`,
      folder: "/work/sample",
      created_ms: Date.now() - ageDays * DAY,
      updated_ms: Date.now() - ageDays * DAY,
      status: "idle",
      archived: false,
      quick: false,
      unused: false,
      unseen: false,
      title_explicit: false,
      workspace: {
         repo_root: null,
         source_folder: "/work/sample",
         worktree_branch: null,
         base_branch: null,
         branch: null,
         pr: null,
      },
      ...over,
   }) as SessionSummary;

function setup(sessions: SessionSummary[]) {
   const noop = vi.fn();
   render(
      <TooltipProvider>
         <SessionList
            sessions={sessions}
            selected={null}
            onSelect={noop}
            onArchive={noop}
            onDelete={noop}
            onRename={noop}
            onResetTitle={noop}
         />
      </TooltipProvider>,
   );
}

afterEach(cleanup);

describe("SessionList auto-hide", () => {
   const list = [session("new", 1), session("old", 20), session("busy", 40, { status: "working" })];

   it("hides inactive Sessions behind a toggle that reveals them", () => {
      setup(list);
      expect(screen.getByText("Task new")).toBeTruthy();
      expect(screen.getByText("Task busy")).toBeTruthy();
      expect(screen.queryByText("Task old")).toBeNull();
      // The folder header still counts all three.
      expect(within(screen.getByRole("button", { name: /sample/ })).getByText("3")).toBeTruthy();
      const toggle = screen.getByRole("button", { name: "1 hidden" });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByText("Task old")).toBeTruthy();
      fireEvent.click(toggle);
      expect(screen.queryByText("Task old")).toBeNull();
   });

   it("shows hidden Sessions in search results", () => {
      setup(list);
      fireEvent.change(screen.getByLabelText("Search sessions"), { target: { value: "old" } });
      // The match is highlighted in the title.
      expect(screen.getByText("old").closest("button")?.textContent).toContain("Task old");
      expect(screen.queryByRole("button", { name: /hidden/ })).toBeNull();
   });
});
