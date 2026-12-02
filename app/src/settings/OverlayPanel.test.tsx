import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OverlayPanel } from "./OverlayPanel";

afterEach(cleanup);

async function setup(stored?: unknown, before?: (client: HarnessClient) => void) {
   const transport = new MockTransport([], []);
   transport.seedAgents("demo");
   const client = new HarnessClient(transport);
   before?.(client);
   if (stored) await client.setAppSetting("quick_agent", stored);
   const save = vi.spyOn(client, "setAppSetting");
   render(<OverlayPanel client={client} />);
   const field = screen.getByRole("combobox", { name: "Agent for quick sessions" });
   await waitFor(() => expect(field.hasAttribute("disabled")).toBe(false));
   return { field, save };
}

describe("OverlayPanel: Agent for quick sessions", () => {
   it("lists Last used, each account of an Agent with several, and the Agent alone otherwise", async () => {
      const { field } = await setup();
      expect(field.textContent).toBe("Last used");
      fireEvent.keyDown(field, { key: "Enter" });
      const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
      expect(options).toEqual(["Last used", "Claude · Work", "Claude · Personal", "Codex"]);
   });

   it("a pick saves a fixed Agent and account; Last used saves the mode", async () => {
      const { field, save } = await setup();
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.click(await screen.findByRole("option", { name: "Claude · Work" }));
      await waitFor(() =>
         expect(save).toHaveBeenCalledWith("quick_agent", {
            mode: "fixed",
            agent_id: "claude-acp",
            account_id: "work",
         }),
      );
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.click(await screen.findByRole("option", { name: "Codex" }));
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith("quick_agent", {
            mode: "fixed",
            agent_id: "codex-acp",
            account_id: null,
         }),
      );
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.click(await screen.findByRole("option", { name: "Last used" }));
      await waitFor(() => expect(save).toHaveBeenLastCalledWith("quick_agent", { mode: "last" }));
   });

   it("accounts that fail to load: the Agents alone, the field still works", async () => {
      const { field } = await setup(undefined, (c) =>
         vi.spyOn(c, "listAgentAccounts").mockRejectedValue(new Error("down")),
      );
      fireEvent.keyDown(field, { key: "Enter" });
      const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
      expect(options).toEqual(["Last used", "Claude", "Codex"]);
      expect(screen.queryByRole("alert")).toBeNull();
   });

   it("shows the stored choice", async () => {
      const { field } = await setup({
         mode: "fixed",
         agent_id: "claude-acp",
         account_id: "personal",
      });
      await waitFor(() => expect(field.textContent).toBe("Claude · Personal"));
   });
});
