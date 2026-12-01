import { HarnessClient, type SessionSummary } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionHeader } from "./SessionHeader";

afterEach(cleanup);

const session: SessionSummary = {
   id: "s1",
   title: "Fix login redirect",
   frontend_id: "chat",
   agent_id: "codex",
   folder: "/Users/me/demo",
   created_ms: 0,
   updated_ms: 0,
   status: "idle",
   archived: false,
   quick: false,
   unused: false,
   unseen: false,
   title_explicit: false,
   workspace: {
      repo_root: null,
      source_folder: "/Users/me/demo",
      worktree_branch: null,
      base_branch: null,
      branch: null,
      pr: null,
      pr_state: null,
      pr_checks: null,
   },
};

function setup(agentUpdates?: number) {
   const onOpenAgentUpdates = vi.fn();
   const { container } = render(
      <TooltipProvider>
         <SessionHeader
            client={new HarnessClient(new MockTransport([], []))}
            session={session}
            onRename={() => {}}
            toolbarRef={() => {}}
            onOpenSettings={() => {}}
            agentUpdates={agentUpdates}
            onOpenAgentUpdates={onOpenAgentUpdates}
         />
      </TooltipProvider>,
   );
   const openGear = () =>
      fireEvent.pointerDown(screen.getByRole("button", { name: "Layout and settings" }), {
         button: 0,
         ctrlKey: false,
         pointerType: "mouse",
      });
   return { container, onOpenAgentUpdates, openGear };
}

describe("SessionHeader Agent updates", () => {
   it("shows a dot on the gear and a menu item that opens the updates", () => {
      const { container, onOpenAgentUpdates, openGear } = setup(2);
      expect(container.querySelector("[data-agent-updates-dot]")).not.toBeNull();
      openGear();
      const items = screen.getAllByRole("menuitem").map((i) => i.textContent);
      expect(items[0]?.trim()).toBe("Agent updates · 2");
      expect(items[1]).toContain("Settings…");
      fireEvent.click(screen.getByRole("menuitem", { name: "Agent updates · 2" }));
      expect(onOpenAgentUpdates).toHaveBeenCalledOnce();
   });

   it("no updates: no dot, no menu item", () => {
      const { container, openGear } = setup(0);
      expect(container.querySelector("[data-agent-updates-dot]")).toBeNull();
      openGear();
      expect(screen.queryByRole("menuitem", { name: /Agent updates/ })).toBeNull();
      expect(screen.getByRole("menuitem", { name: /Settings…/ })).toBeTruthy();
   });
});
