import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SemanticSearchSection } from "./SemanticSearchSection";

afterEach(cleanup);

async function setup(semantic?: string) {
   const transport = new MockTransport([], []);
   if (semantic) transport.seedSemantic(semantic);
   const client = new HarnessClient(transport);
   const save = vi.spyOn(client, "setAppSetting");
   render(<SemanticSearchSection client={client} />);
   const toggle = screen.getByRole("switch", { name: "Semantic search" });
   await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
   return { toggle, save, client };
}

describe("SemanticSearchSection", () => {
   it("off: the switch and its help, no state line", async () => {
      const { toggle } = await setup();
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(screen.getByText(/about 140 MB/)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
   });

   it("turning it on saves the setting and shows the download", async () => {
      const { toggle, save } = await setup();
      fireEvent.click(toggle);
      await waitFor(() => expect(save).toHaveBeenCalledWith("search", { semantic: true }));
      expect(
         await screen.findByText(/^Downloading helper and model · \d+ \/ 140 MB$/),
      ).toBeTruthy();
   });

   it("downloading: Cancel turns it off", async () => {
      const { save } = await setup("downloading");
      expect(await screen.findByText("Downloading helper and model · 62 / 140 MB")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(save).toHaveBeenCalledWith("search", { semantic: false }));
      await waitFor(() =>
         expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false"),
      );
   });

   it("loading and embedding", async () => {
      await setup("loading");
      expect(await screen.findByText("Loading model…")).toBeTruthy();
      cleanup();
      await setup("embedding");
      expect(await screen.findByText("Embedding messages · 1 240 / 8 000")).toBeTruthy();
   });

   it("ready: Remove downloads turns it off, then removes them", async () => {
      const { save, client } = await setup("ready");
      const remove = vi.spyOn(client, "removeSemanticDownloads");
      fireEvent.click(await screen.findByRole("button", { name: "Remove downloads" }));
      await waitFor(() => expect(save).toHaveBeenCalledWith("search", { semantic: false }));
      await waitFor(() => expect(remove).toHaveBeenCalledOnce());
      expect(save.mock.invocationCallOrder[0]!).toBeLessThan(remove.mock.invocationCallOrder[0]!);
      expect(await screen.findByText("Downloads removed.")).toBeTruthy();
   });

   it("failed: the error and Retry, which saves it on again", async () => {
      const { save } = await setup("failed");
      expect((await screen.findByRole("alert")).textContent).toMatch(/does not match its checksum/);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(save).toHaveBeenCalledWith("search", { semantic: true }));
   });

   it("failed: Remove downloads turns it off, then removes them", async () => {
      const { save, client } = await setup("failed");
      const remove = vi.spyOn(client, "removeSemanticDownloads");
      fireEvent.click(await screen.findByRole("button", { name: "Remove downloads" }));
      await waitFor(() => expect(remove).toHaveBeenCalledOnce());
      expect(save).toHaveBeenCalledWith("search", { semantic: false });
      expect(await screen.findByText("Downloads removed.")).toBeTruthy();
   });

   it("after turning it on, reads again while the host still reports the state from before", async () => {
      const { toggle, client } = await setup();
      const real = client.search.bind(client);
      // The first read after the save: the host has not started yet.
      vi.spyOn(client, "search").mockImplementationOnce(async (q) => ({
         ...(await real(q)),
         semantic: { type: "Off" },
      }));
      fireEvent.click(toggle);
      expect(await screen.findByText("Starting…")).toBeTruthy();
      expect(
         await screen.findByText(/^Downloading helper and model/, {}, { timeout: 3000 }),
      ).toBeTruthy();
   });
});
