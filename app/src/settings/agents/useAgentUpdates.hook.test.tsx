import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../platform/toast";
import { useAgentUpdates } from "./useAgentUpdates";

afterEach(cleanup);

function Probe({ client, onReview }: { client: HarnessClient; onReview: () => void }) {
   const u = useAgentUpdates(client, onReview);
   return (
      <p data-testid="counts">
         count {u.count} fresh {u.fresh}
      </p>
   );
}

async function setup() {
   const transport = new MockTransport([], []);
   transport.seedAgents("updating");
   const client = new HarnessClient(transport);
   const later = vi.spyOn(client, "dismissAgentUpdates");
   const updateAgents = vi.spyOn(client, "updateAgents");
   const onReview = vi.fn();
   render(
      <ToastProvider>
         <Probe client={client} onReview={onReview} />
      </ToastProvider>,
   );
   // Claude downloading, Codex waiting, OpenCode and Kestrel available.
   await waitFor(() => expect(screen.getByTestId("counts").textContent).toBe("count 4 fresh 2"));
   const announce = async () => {
      const updates = await client.getAgentUpdates();
      act(() =>
         transport.emitApp({ type: "AgentUpdatesChanged", updates, announce: "badge_toast" }),
      );
   };
   return { transport, client, later, updateAgents, onReview, announce };
}

describe("useAgentUpdates", () => {
   it("announces found updates once with Update all, Review and Later", async () => {
      const { later, onReview, announce } = await setup();
      await announce();
      expect(screen.getByRole("status").textContent).toContain("Agent updates · 2");
      expect(screen.getByText("OpenCode 0.5.0 · Kestrel 2.4.0")).toBeTruthy();
      expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
         "Update all",
         "Review",
         "Later",
         "",
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Later" }));
      await waitFor(() => expect(later).toHaveBeenCalledWith(["opencode", "kestrel-acp"]));
      // Later hides the dot and toast, not the count.
      await waitFor(() => expect(screen.getByTestId("counts").textContent).toBe("count 4 fresh 0"));
      expect(onReview).not.toHaveBeenCalled();
   });

   it("badge only: no toast", async () => {
      const { client, transport } = await setup();
      const updates = await client.getAgentUpdates();
      act(() => transport.emitApp({ type: "AgentUpdatesChanged", updates, announce: "badge" }));
      expect(screen.queryByRole("status")).toBeNull();
   });

   it("Update all that waits for working sessions says so once; Install now runs it", async () => {
      const { updateAgents, announce } = await setup();
      await announce();
      fireEvent.click(screen.getByRole("button", { name: "Update all" }));
      await waitFor(() =>
         expect(updateAgents).toHaveBeenCalledWith(
            ["claude-acp", "codex-acp", "opencode", "kestrel-acp"],
            false,
         ),
      );
      const card = await screen.findByText("Update waits for working sessions");
      expect(card).toBeTruthy();
      expect(screen.getByText(/Codex: 2 sessions are working/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Install now" }));
      await waitFor(() => expect(updateAgents).toHaveBeenLastCalledWith(["codex-acp"], true));
   });
});
