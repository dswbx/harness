import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { Command, CommandList } from "@harness/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandOverlay } from "./CommandOverlay";
import { HitRow, type RowContext } from "./HitRow";
import { hit } from "./testData";
import { DEBOUNCE_MS, INDEXING_POLL_MS } from "./useSearch";

afterEach(cleanup);

function setup(semantic?: string, search?: HarnessClient["search"]) {
   const transport = new MockTransport([], []);
   if (semantic) transport.seedSemantic(semantic);
   const client = new HarnessClient(transport);
   if (search) client.search = search;
   const onAction = vi.fn();
   render(
      <CommandOverlay
         open
         onOpenChange={() => {}}
         client={client}
         sessions={[]}
         current={null}
         panels={[]}
         commands={[]}
         onAction={onAction}
      />,
   );
   const input = screen.getByRole("combobox");
   /** Enter: the Session the overlay opens (the row it acts on, not only the one cmdk marks). */
   const opened = () => {
      onAction.mockClear();
      fireEvent.keyDown(input, { key: "Enter" });
      return (onAction.mock.calls[0]?.[0] as { sessionId?: string } | undefined)?.sessionId;
   };
   return { input, opened };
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

describe("CommandOverlay: selection while typing", () => {
   /** Hits titled `t`, one Session each, as the core sends them. */
   const reply = (titles: string[]) => ({
      hits: titles.map((t) => ({
         kind: "user_message" as const,
         session_id: `s-${t}`,
         thread_id: "main",
         seq: 1,
         path: null,
         live: null,
         title: t,
         snippet: t,
         title_ranges: [],
         snippet_ranges: [],
         ts_ms: 0,
         match: "body" as const,
         more_in_session: 0,
      })),
      counts: [],
      index: { type: "Ready" as const },
      semantic: { type: "Off" as const },
   });
   const selectedTitle = () =>
      document.querySelector('[cmdk-item][data-selected="true"]')?.textContent ?? "";

   it("a new query selects its own first row, not the old first row further down", async () => {
      const search = vi.fn(async ({ query }: { query: string }) =>
         reply(query === "a" ? ["Old first", "Other"] : ["New first", "Middle", "Old first"]),
      ) as unknown as HarnessClient["search"];
      const { input } = setup(undefined, search);
      fireEvent.change(input, { target: { value: "a" } });
      await waitFor(() => expect(selectedTitle()).toContain("Old first"));
      fireEvent.change(input, { target: { value: "ab" } });
      await waitFor(() => expect(document.body.textContent).toContain("New first"));
      expect(selectedTitle()).toContain("New first");
   });

   it("Ctrl+N moves the selection (cmdk's vim keys), and it stays there", async () => {
      const search = vi.fn(async () =>
         reply(["One", "Two", "Three"]),
      ) as unknown as HarnessClient["search"];
      const { input, opened } = setup(undefined, search);
      fireEvent.change(input, { target: { value: "a" } });
      await waitFor(() => expect(selectedTitle()).toContain("One"));
      fireEvent.keyDown(input, { key: "n", ctrlKey: true });
      await waitFor(() => expect(selectedTitle()).toContain("Two"));
      expect(opened()).toBe("s-Two");
   });

   it("a new query forgets the row picked before: PageDown or a pointer off the rows keeps row 1", async () => {
      const search = vi.fn(async ({ query }: { query: string }) =>
         reply(query === "a" ? ["One", "Two"] : ["New", "Mid", "One", "Two"]),
      ) as unknown as HarnessClient["search"];
      const { input, opened } = setup(undefined, search);
      fireEvent.change(input, { target: { value: "a" } });
      await waitFor(() => expect(selectedTitle()).toContain("One"));
      fireEvent.keyDown(input, { key: "ArrowDown" });
      await waitFor(() => expect(selectedTitle()).toContain("Two"));
      fireEvent.change(input, { target: { value: "ab" } });
      await waitFor(() => expect(selectedTitle()).toContain("New"));
      fireEvent.keyDown(input, { key: "PageDown" });
      const heading = document.querySelector("[cmdk-group-heading]");
      if (heading) fireEvent.pointerMove(heading);
      expect(selectedTitle()).toContain("New");
      expect(opened()).toBe("s-New");
   });

   it("after the user moves, the selection stays on that row", async () => {
      const search = vi.fn(async () =>
         reply(["One", "Two", "Three"]),
      ) as unknown as HarnessClient["search"];
      const { input } = setup(undefined, search);
      fireEvent.change(input, { target: { value: "a" } });
      await waitFor(() => expect(selectedTitle()).toContain("One"));
      fireEvent.keyDown(input, { key: "ArrowDown" });
      await waitFor(() => expect(selectedTitle()).toContain("Two"));
   });
});

describe("CommandOverlay: closed", () => {
   it("sends no search while closed, also while the index builds; reopens empty", async () => {
      const client = new HarnessClient(new MockTransport([], []));
      const queries: string[] = [];
      client.search = vi.fn(async ({ query }: { query: string }) => {
         queries.push(query);
         return {
            hits: [],
            counts: [],
            index: { type: "Indexing" as const, done: 1, total: 4 },
            semantic: { type: "Off" as const },
         };
      }) as unknown as HarnessClient["search"];
      const overlay = (open: boolean) => (
         <CommandOverlay
            open={open}
            onOpenChange={() => {}}
            client={client}
            sessions={[]}
            current={null}
            panels={[]}
            commands={[]}
            onAction={() => {}}
         />
      );
      const { rerender } = render(overlay(true));
      fireEvent.change(screen.getByRole("combobox"), { target: { value: "made-up" } });
      await waitFor(() => expect(queries.filter((q) => q === "made-up").length).toBeGreaterThan(0));
      rerender(overlay(false));
      const sent = queries.length;
      // Longer than the poll while the index builds.
      await new Promise((r) => setTimeout(r, INDEXING_POLL_MS + 300));
      expect(queries.length).toBe(sent);
      rerender(overlay(true));
      await waitFor(() =>
         expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe(""),
      );
      await new Promise((r) => setTimeout(r, DEBOUNCE_MS + 50));
      expect(queries.slice(sent).filter((q) => q !== "")).toEqual([]);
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
