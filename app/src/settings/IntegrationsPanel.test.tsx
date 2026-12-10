import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationsPanel } from "./IntegrationsPanel";

afterEach(cleanup);

async function setup() {
   const client = new HarnessClient(new MockTransport([], []));
   const save = vi.spyOn(client, "setLinearSettings");
   render(<IntegrationsPanel client={client} />);
   await screen.findByText("Harness");
   return { client, save };
}

describe("IntegrationsPanel", () => {
   it("shows the workspace, user and teams when connected", async () => {
      await setup();
      expect(screen.getByText("Sam Rivera")).toBeTruthy();
      expect(screen.getByText("HAR", { selector: "[title]" })).toBeTruthy();
      expect(screen.getByText("OPS", { selector: "[title]" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
   });

   it("a rejected key shows the error and stays disabled while pending", async () => {
      const { client } = await setup();
      await client.linearClearKey();
      const input = (await screen.findByLabelText("Personal API key")) as HTMLInputElement;
      expect(input.type).toBe("password");
      fireEvent.change(input, { target: { value: "bad" } });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      expect(input.disabled).toBe(true);
      await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
      expect(input.disabled).toBe(false);
   });

   it("adds a prefix in upper case, de-dups, and removes it", async () => {
      const { save } = await setup();
      const field = screen.getByLabelText("Add issue key prefix");
      fireEvent.change(field, { target: { value: "ops" } });
      fireEvent.keyDown(field, { key: "Enter" });
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(
            expect.objectContaining({ prefixes: ["HAR", "OPS"] }),
         ),
      );
      fireEvent.change(field, { target: { value: "har," } });
      expect(save).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Remove HAR" }));
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ prefixes: ["OPS"] })),
      );
   });

   it("rejects an invalid prefix", async () => {
      const { save } = await setup();
      const field = screen.getByLabelText("Add issue key prefix");
      fireEvent.change(field, { target: { value: "1ab" } });
      fireEvent.keyDown(field, { key: "Enter" });
      expect(screen.getByRole("alert").textContent).toContain("not a valid key");
      expect(save).not.toHaveBeenCalled();
   });

   it("a team key suggestion adds that prefix", async () => {
      const { save } = await setup();
      fireEvent.click(screen.getByRole("button", { name: "+ OPS" }));
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(
            expect.objectContaining({ prefixes: ["HAR", "OPS"] }),
         ),
      );
   });

   it("the switches save the setting", async () => {
      const { save } = await setup();
      fireEvent.click(screen.getByRole("switch", { name: /issue title and description/ }));
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ issue_context: false })),
      );
      fireEvent.click(screen.getByRole("switch", { name: /linear_get/ }));
      await waitFor(() =>
         expect(save).toHaveBeenLastCalledWith(
            expect.objectContaining({ issue_context: false, agent_tools: false }),
         ),
      );
   });

   it("a failed save shows the error and restores the setting", async () => {
      const { client } = await setup();
      vi.spyOn(client, "setLinearSettings").mockRejectedValue(new Error("disk full"));
      const sw = screen.getByRole("switch", { name: /linear_get/ });
      fireEvent.click(sw);
      await screen.findByText(/disk full/);
      await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
   });

   it("unreachable: keeps the key, says it can't reach Linear, Test checks again", async () => {
      const transport = new MockTransport([], []);
      transport.linearOffline = true;
      const client = new HarnessClient(transport);
      const check = vi.spyOn(client, "linearStatus");
      render(<IntegrationsPanel client={client} />);
      expect((await screen.findByRole("alert")).textContent).toBe(
         "Can't reach Linear: error sending request",
      );
      expect(screen.getByText("The key is stored in the Keychain.")).toBeTruthy();
      expect(screen.queryByLabelText("Personal API key")).toBeNull();
      transport.linearOffline = false;
      fireEvent.click(screen.getByRole("button", { name: "Test" }));
      await screen.findByText("Works.");
      expect(check).toHaveBeenLastCalledWith(true);
      expect(screen.getByText("Harness")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
   });

   it("a key from the environment hides Disconnect", async () => {
      const client = new HarnessClient(new MockTransport([], []));
      const status = await client.linearStatus();
      vi.spyOn(client, "linearStatus").mockResolvedValue({ ...status, source: "env" });
      render(<IntegrationsPanel client={client} />);
      await screen.findByText("Harness");
      expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
      expect(screen.getByRole("button", { name: "Test" })).toBeTruthy();
      expect(screen.getByText("LINEAR_API_KEY")).toBeTruthy();
   });

   it("GitHub row says how to sign in", async () => {
      const client = new HarnessClient(new MockTransport([], []));
      vi.spyOn(client, "githubStatus").mockResolvedValue(null);
      render(<IntegrationsPanel client={client} />);
      await screen.findByText("gh auth login");
   });
});
