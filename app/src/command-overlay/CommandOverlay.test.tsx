import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { Command, CommandList } from "@harness/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CommandOverlay } from "./CommandOverlay";
import { HitRow, type RowContext } from "./HitRow";
import { hit } from "./testData";

afterEach(cleanup);

function setup(semantic?: string) {
   const transport = new MockTransport([], []);
   if (semantic) transport.seedSemantic(semantic);
   const client = new HarnessClient(transport);
   render(
      <CommandOverlay
         open
         onOpenChange={() => {}}
         client={client}
         sessions={[]}
         current={null}
         panels={[]}
         commands={[]}
         onAction={() => {}}
      />,
   );
   return { input: screen.getByRole("combobox") };
}

const modeButton = (name: string) =>
   screen.findByRole("button", { name: new RegExp(`^Search mode: ${name}\\.`) });

describe("CommandOverlay: search modes", () => {
   it("opens in Smart; Tab and a click step forward, Shift+Tab back", async () => {
      const { input } = setup("ready");
      const button = await modeButton("Smart");
      expect(button.getAttribute("aria-label")).toContain("press Tab for the next mode");
      expect(screen.getByText("Next mode")).toBeTruthy();
      fireEvent.keyDown(input, { key: "Tab" });
      await modeButton("Full text");
      fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
      await modeButton("Smart");
      fireEvent.click(await modeButton("Smart"));
      await modeButton("Full text");
   });

   it("semantic search off: a plain icon, Tab changes nothing, no mode hints", async () => {
      const { input } = setup();
      // The state is read once on open.
      await waitFor(() => expect(screen.queryByRole("button", { name: /Search mode/ })).toBeNull());
      fireEvent.keyDown(input, { key: "Tab" });
      expect(screen.queryByRole("button", { name: /Search mode/ })).toBeNull();
      expect(screen.queryByText("Next mode")).toBeNull();
      expect(document.activeElement).toBe(input);
   });

   it("shows embed progress in the footer", async () => {
      setup("embedding");
      expect(await screen.findByText("Embedding 1 240 / 8 000")).toBeTruthy();
   });
});

describe("HitRow", () => {
   const ctx = {
      sessions: new Map(),
      client: {} as RowContext["client"],
      query: "port",
      agentName: (id: string) => id,
      now: 0,
   } satisfies RowContext;
   const row = (match: "body" | "semantic") =>
      render(
         <Command>
            <CommandList>
               <HitRow
                  item={{ kind: "hit", key: "k", hit: hit({ match }) }}
                  ctx={ctx}
                  onSelect={() => {}}
               />
            </CommandList>
         </Command>,
      );

   it("marks a hit found by meaning", () => {
      row("semantic");
      expect(screen.getByText("Meaning")).toBeTruthy();
   });

   it("no badge for a full-text hit", () => {
      row("body");
      expect(screen.queryByText("Meaning")).toBeNull();
   });
});
