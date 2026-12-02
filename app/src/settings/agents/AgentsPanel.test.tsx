import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsPanel, type AgentsTarget } from "../AgentsPanel";
import { useAgentUpdates } from "./useAgentUpdates";

afterEach(cleanup);

function setup(target?: AgentsTarget) {
   const transport = new MockTransport([], []);
   transport.seedAgents("demo");
   const client = new HarnessClient(transport);
   const hold = vi.spyOn(client, "holdAgentVersion");
   const rollback = vi.spyOn(client, "rollbackAgent");
   render(
      <TooltipProvider>
         <AgentsPanel client={client} target={target} />
      </TooltipProvider>,
   );
   return { hold, rollback };
}

/** Radix Tabs switch on mouse down, not on click. */
const pickTab = (name: string) =>
   fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0, ctrlKey: false });

const openRow = async (name: string) => {
   fireEvent.click(await screen.findByRole("button", { name }));
   await screen.findByRole("navigation", { name: "breadcrumb" });
};

describe("AgentsPanel", () => {
   it("lists installed Agents with their version, update and status", async () => {
      setup();
      const row = (await screen.findByRole("button", { name: "Claude" })).closest("tr")!;
      expect(within(row).getByText("v1.1.0")).toBeTruthy();
      expect(within(row).getByText("v1.2.0")).toBeTruthy();
      // Accounts decide the status: Personal needs a sign-in.
      expect(await within(row).findByText("Needs sign-in")).toBeTruthy();
      expect(within(row).getByText("2")).toBeTruthy();
      const codex = screen.getByRole("button", { name: "Codex" }).closest("tr")!;
      expect(within(codex).queryByText(/v1\.2\.0|↑/)).toBeNull();
      // Only the implicit account, never seen: the check decides.
      expect(within(codex).getByText("1")).toBeTruthy();
      expect(within(codex).getByText("Check passed")).toBeTruthy();
   });

   it("the filter narrows the table", async () => {
      setup();
      await screen.findByRole("button", { name: "Claude" });
      fireEvent.change(screen.getByRole("textbox", { name: "Filter Agents" }), {
         target: { value: "cod" },
      });
      expect(screen.queryByRole("button", { name: "Claude" })).toBeNull();
      expect(screen.getByRole("button", { name: "Codex" })).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Filter Agents" }), {
         target: { value: "nothing like it" },
      });
      expect(screen.getByText("No Agents match.")).toBeTruthy();
   });

   it("a row opens the detail page; the breadcrumb goes back", async () => {
      setup();
      await openRow("Claude");
      expect(screen.getByRole("heading", { name: "Claude" })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Update to v1\.2\.0/ })).toBeTruthy();
      expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
         "Overview",
         "Accounts2",
         "Settings",
         "Versions",
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Agents" }));
      await screen.findByRole("tab", { name: /Installed/ });
      expect(screen.queryByRole("navigation", { name: "breadcrumb" })).toBeNull();
   });

   it("Hold in the more menu calls the client", async () => {
      const { hold } = setup();
      await openRow("Claude");
      fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), {
         button: 0,
         ctrlKey: false,
         pointerType: "mouse",
      });
      fireEvent.click(screen.getByRole("menuitem", { name: /Hold this version/ }));
      await waitFor(() => expect(hold).toHaveBeenCalledWith("claude-acp", true));
      // Held: the update button is gone, and the menu offers to release.
      await waitFor(() => expect(screen.queryByRole("button", { name: /Update to/ })).toBeNull());
   });

   it("Versions: the hold switch and rollback call the client", async () => {
      const { hold, rollback } = setup({ agentId: "claude-acp", tab: "versions" });
      const sw = await screen.findByRole("switch", { name: /Hold this version/ });
      fireEvent.click(sw);
      await waitFor(() => expect(hold).toHaveBeenCalledWith("claude-acp", true));
      fireEvent.click(screen.getByRole("button", { name: "Roll back" }));
      await waitFor(() => expect(rollback).toHaveBeenCalledWith("claude-acp"));
      // Rolled back to 1.0.0 and held there; no older version kept.
      expect(await screen.findByText("v1.0.0")).toBeTruthy();
      expect(screen.getByText("None kept.")).toBeTruthy();
      expect(
         screen.getByRole("switch", { name: /Hold this version/ }).getAttribute("aria-checked"),
      ).toBe("true");
   });

   it("Edit in Settings shows one account's rows; a later visit shows every row", async () => {
      setup({ agentId: "claude-acp", tab: "accounts" });
      const edit = await screen.findAllByRole("button", { name: "Edit in Settings" });
      fireEvent.click(edit[0]!);
      const filter = await screen.findByRole("combobox", { name: "Edit values for" });
      expect(filter.textContent).toBe("Work");
      pickTab("Overview");
      pickTab("Settings");
      await waitFor(() =>
         expect(screen.getByRole("combobox", { name: "Edit values for" }).textContent).toBe(
            "All accounts",
         ),
      );
   });

   it("the tabs switch between overview and versions", async () => {
      setup({ agentId: "codex-acp" });
      await screen.findByText("Sessions using it");
      pickTab("Versions");
      expect(await screen.findByText("Current version")).toBeTruthy();
   });
});

function WithUpdates({ client }: { client: HarnessClient }) {
   const updates = useAgentUpdates(client, () => {});
   return <AgentsPanel client={client} updates={updates} />;
}

describe("AgentsPanel with Agent updates", () => {
   it("a failed update keeps the old version and offers to skip; prefs list the skipped one", async () => {
      const transport = new MockTransport([], []);
      transport.seedAgents("failed");
      const client = new HarnessClient(transport);
      const skip = vi.spyOn(client, "skipAgentVersion");
      render(
         <TooltipProvider>
            <WithUpdates client={client} />
         </TooltipProvider>,
      );
      const row = (await screen.findByText("Kept v1.1.0 · check failed")).closest("tr")!;
      expect(screen.getByText("1 update available")).toBeTruthy();
      // Codex 0.10.0 is skipped: no update badge, listed under Skipped versions.
      const codex = screen.getByRole("button", { name: "Codex" }).closest("tr")!;
      expect(within(codex).queryByText("v0.10.0")).toBeNull();
      expect(screen.getByText("Not offered and never installed on their own.")).toBeTruthy();
      fireEvent.click(within(row).getByRole("button", { name: "Skip this version" }));
      await waitFor(() => expect(skip).toHaveBeenCalledWith("claude-acp", "1.2.0", true));
      await waitFor(() => expect(screen.queryByText("1 update available")).toBeNull());
      expect(screen.getAllByRole("button", { name: "Unskip" })).toHaveLength(2);
   });

   it("updating: the version cells show downloading, waiting and the banner counts all", async () => {
      const transport = new MockTransport([], []);
      transport.seedAgents("updating");
      const client = new HarnessClient(transport);
      render(
         <TooltipProvider>
            <WithUpdates client={client} />
         </TooltipProvider>,
      );
      expect(await screen.findByText("4 updates available")).toBeTruthy();
      expect(screen.getByText("Downloading v1.2.0 · 40%")).toBeTruthy();
      expect(screen.getByText("Waiting for 2 sessions")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Install now" })).toBeTruthy();
   });
});
