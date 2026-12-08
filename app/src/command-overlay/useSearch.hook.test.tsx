import type { HarnessClient, SearchHit } from "@harness/api";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hit } from "./testData";
import { DEBOUNCE_MS, INDEXING_POLL_MS, mergeExpanded, toOverlayHit, useSearch } from "./useSearch";

type SearchQuery = Parameters<HarnessClient["search"]>[0];
type SearchResults = Awaited<ReturnType<HarnessClient["search"]>>;

afterEach(cleanup);
beforeEach(() => {
   vi.useFakeTimers();
});
afterEach(() => {
   vi.useRealTimers();
});

const coreHit = (o: Partial<SearchHit> = {}): SearchHit => ({
   kind: "agent_message",
   session_id: "s1",
   thread_id: "main",
   seq: 4,
   path: null,
   live: null,
   title: "Made-up",
   snippet: "the port",
   title_ranges: [],
   snippet_ranges: [[4, 8]],
   ts_ms: 0,
   match: "body",
   more_in_session: 0,
   ...o,
});

/** A client whose replies the test sends, in any order. */
function fakeClient() {
   const calls: { q: SearchQuery; reply: (r: SearchResults) => void }[] = [];
   const client = {
      search: vi.fn(
         (q: SearchQuery) =>
            new Promise<SearchResults>((resolve) => calls.push({ q, reply: resolve })),
      ),
   };
   return { client, calls };
}
const ready = (title: string): SearchResults => ({
   hits: [coreHit({ title })],
   counts: [],
   index: { type: "Ready" },
});
const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const settle = () => act(async () => {});

describe("useSearch", () => {
   it("debounces, then drops a reply that comes back after a newer one", async () => {
      const f = fakeClient();
      const { result, rerender } = renderHook(({ q }) => useSearch(f.client, q, "all"), {
         initialProps: { q: "po" },
      });
      await tick(DEBOUNCE_MS - 1);
      expect(f.client.search).not.toHaveBeenCalled();
      await tick(1);
      expect(f.calls).toHaveLength(1);
      rerender({ q: "port" });
      await tick(DEBOUNCE_MS);
      expect(f.calls.map((c) => c.q.query)).toEqual(["po", "port"]);
      f.calls[1]!.reply(ready("new"));
      await settle();
      f.calls[0]!.reply(ready("old"));
      await settle();
      expect(result.current.hits.map((h) => h.title)).toEqual(["new"]);
   });

   it("typing fast sends only the last query", async () => {
      const f = fakeClient();
      const { rerender } = renderHook(({ q }) => useSearch(f.client, q, "all"), {
         initialProps: { q: "p" },
      });
      for (const q of ["po", "por", "port"]) {
         await tick(DEBOUNCE_MS / 2);
         rerender({ q });
      }
      await tick(DEBOUNCE_MS);
      expect(f.calls.map((c) => c.q.query)).toEqual(["port"]);
   });

   it("asks again every second while indexing, and stops when ready", async () => {
      const f = fakeClient();
      const { result } = renderHook(() =>
         useSearch(f.client, "port", "messages", { currentFolder: "/work/a" }),
      );
      await tick(DEBOUNCE_MS);
      expect(f.calls[0]!.q).toEqual({
         query: "port",
         scopes: ["messages"],
         filters: { current_folder: "/work/a", session_id: null },
         semantic: false,
      });
      f.calls[0]!.reply({ hits: [], counts: [], index: { type: "Indexing", done: 1, total: 4 } });
      await settle();
      expect(result.current.indexing).toEqual({ done: 1, total: 4 });
      await tick(INDEXING_POLL_MS);
      expect(f.calls).toHaveLength(2);
      f.calls[1]!.reply(ready("done"));
      await settle();
      expect(result.current.indexing).toBeNull();
      await tick(INDEXING_POLL_MS * 3);
      expect(f.calls).toHaveLength(2);
   });

   it("no query or the Commands scope: no request, no hits", async () => {
      const f = fakeClient();
      const { result, rerender } = renderHook(({ q, s }) => useSearch(f.client, q, s), {
         initialProps: { q: "  ", s: "all" as "all" | "commands" },
      });
      rerender({ q: "port", s: "commands" });
      await tick(DEBOUNCE_MS * 2);
      expect(f.client.search).not.toHaveBeenCalled();
      expect(result.current).toEqual({ hits: [], indexing: null, semantic: null });
   });

   it("passes Smart mode through as `semantic`, and asks again when the mode changes", async () => {
      const f = fakeClient();
      const { rerender } = renderHook(
         ({ smart }) => useSearch(f.client, "port", "all", { semantic: smart }),
         { initialProps: { smart: true } },
      );
      await tick(DEBOUNCE_MS);
      expect(f.calls[0]!.q.semantic).toBe(true);
      rerender({ smart: false });
      await tick(DEBOUNCE_MS);
      expect(f.calls.map((c) => c.q.semantic)).toEqual([true, false]);
   });

   it("while semantic search embeds, reads only its state every second, then the query once", async () => {
      const f = fakeClient();
      const { result } = renderHook(() => useSearch(f.client, "port", "all", { semantic: true }));
      await tick(DEBOUNCE_MS);
      f.calls[0]!.reply({
         ...ready("a"),
         semantic: { type: "Embedding", done: 10, total: 80 },
      });
      await settle();
      expect(result.current.semantic).toEqual({ type: "Embedding", done: 10, total: 80 });
      await tick(INDEXING_POLL_MS);
      // The state only (an empty query), not the user's query; the hits stay.
      expect(f.calls.map((c) => c.q)).toHaveLength(2);
      expect(f.calls[1]!.q).toEqual({ query: "" });
      f.calls[1]!.reply({
         ...ready("ignored"),
         semantic: { type: "Embedding", done: 40, total: 80 },
      });
      await settle();
      expect(result.current.semantic).toEqual({ type: "Embedding", done: 40, total: 80 });
      expect(result.current.hits.map((h) => h.title)).toEqual(["a"]);
      await tick(INDEXING_POLL_MS);
      expect(f.calls[2]!.q).toEqual({ query: "" });
      f.calls[2]!.reply({ ...ready("ignored"), semantic: { type: "Ready" } });
      await settle();
      // Done: the query once more, for the full results.
      expect(f.calls[3]!.q.query).toBe("port");
      f.calls[3]!.reply({ ...ready("b"), semantic: { type: "Ready" } });
      await settle();
      expect(result.current).toMatchObject({ semantic: { type: "Ready" } });
      expect(result.current.hits.map((h) => h.title)).toEqual(["b"]);
      await tick(INDEXING_POLL_MS * 3);
      expect(f.calls).toHaveLength(4);
   });

   it("disabled: stops asking and the state reads, keeps the last hits, asks again when enabled", async () => {
      const f = fakeClient();
      const { result, rerender } = renderHook(
         ({ enabled }) => useSearch(f.client, "port", "all", { semantic: true, enabled }),
         { initialProps: { enabled: true } },
      );
      await tick(DEBOUNCE_MS);
      f.calls[0]!.reply({
         ...ready("a"),
         index: { type: "Indexing", done: 1, total: 4 },
         semantic: { type: "Embedding", done: 1, total: 4 },
      });
      await settle();
      rerender({ enabled: false });
      await tick(INDEXING_POLL_MS * 3);
      expect(f.calls).toHaveLength(1);
      expect(result.current.hits.map((h) => h.title)).toEqual(["a"]);
      rerender({ enabled: true });
      await tick(DEBOUNCE_MS);
      expect(f.calls.map((c) => c.q.query)).toEqual(["port", "port"]);
   });

   it("a reply after unmount is dropped", async () => {
      const f = fakeClient();
      const { result, unmount } = renderHook(() => useSearch(f.client, "port", "all"));
      await tick(DEBOUNCE_MS);
      unmount();
      f.calls[0]!.reply(ready("late"));
      await settle();
      expect(result.current.hits).toEqual([]);
   });
});

describe("toOverlayHit", () => {
   it("maps live hits to the panel that shows them", () => {
      expect(
         toOverlayHit(coreHit({ kind: "terminal", live: { type: "Terminal", terminal_id: 2 } })),
      ).toMatchObject({ kind: "terminal", panel: "terminal", match: "body" });
      expect(
         toOverlayHit(coreHit({ kind: "app_log", live: { type: "App", app_id: "web" } })),
      ).toMatchObject({ kind: "app", panel: "app:web" });
      expect(toOverlayHit(coreHit())).toMatchObject({
         kind: "agent_message",
         sessionId: "s1",
         threadId: "main",
         seq: 4,
         panel: null,
         snippetRanges: [[4, 8]],
      });
   });
});

describe("mergeExpanded", () => {
   it("puts the expanded Session's hits where its first hit was", () => {
      const main = [
         hit({ sessionId: "a", title: "a1" }),
         hit({ sessionId: "b", title: "b1", moreInSession: 2 }),
         hit({ sessionId: "c", title: "c1" }),
         hit({ sessionId: "b", kind: "panel", title: "b-panel" }),
      ];
      const more = ["b1", "b2", "b3"].map((title) => hit({ sessionId: "b", title }));
      const got = mergeExpanded(main, more, "b");
      expect(got.map((h) => h.title)).toEqual(["a1", "b1", "b2", "b3", "c1"]);
      expect(got.every((h) => h.moreInSession === 0)).toBe(true);
      expect(mergeExpanded(main, [], "b")).toBe(main);
      expect(mergeExpanded(main, more, null)).toBe(main);
   });
});
