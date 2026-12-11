import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ttls from "../../testdata/linear-ttl.json";
import { createSessionApi } from "../client/client";
import { CommandError } from "../errors";
import type { LinearIssue, LinearIssueEntry } from "../generated";
import { MockTransport } from "../mock/mock";
import { createIssueSearch, createIssueStore, ISSUE_BATCH, issueTtl } from "./issueStore";

let now = 0;
beforeEach(() => {
   vi.useFakeTimers();
   now = 1_000_000;
});
afterEach(() => vi.useRealTimers());

const issue = (key: string, type = "started"): LinearIssue =>
   ({ identifier: key, state: { name: "S", type, color: "#000" } }) as LinearIssue;

/** A fake `lookupIssues` that records its calls and answers from `issues` (or fails). */
function fake(issues: Record<string, LinearIssue>) {
   const calls: string[][] = [];
   let fail: Error | null = null;
   const api = {
      lookupIssues: async (keys: string[]): Promise<LinearIssueEntry[]> => {
         calls.push(keys);
         if (fail) throw fail;
         return keys.map((k) =>
            issues[k] ? { status: "found", issue: issues[k] } : { status: "missing" },
         );
      },
   };
   return { api, calls, setFail: (f: Error | null) => (fail = f) };
}

it("batches lookups within the delay into one call, and caches by state", async () => {
   const { api, calls } = fake({ "HAR-1": issue("HAR-1"), "HAR-2": issue("HAR-2", "completed") });
   const store = createIssueStore(api, { now: () => now });
   const seen = vi.fn();
   store.subscribe(seen);
   for (const k of ["HAR-1", "HAR-2", "HAR-3", "har-1"]) store.request(k);
   expect(store.peek("HAR-1")).toEqual({ status: "loading" });
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toEqual([["HAR-1", "HAR-2", "HAR-3"]]);
   expect(seen).toHaveBeenCalledTimes(1);
   expect(store.peek("har-1")).toMatchObject({ status: "found" });
   expect(store.peek("HAR-3")).toEqual({ status: "missing" });

   now += (ttls.openSecs + 1) * 1000;
   for (const k of ["HAR-1", "HAR-2", "HAR-3"]) store.request(k);
   await vi.advanceTimersByTimeAsync(30);
   expect(calls[1]).toEqual(["HAR-1"]);
   now += ttls.missingSecs * 1000;
   for (const k of ["HAR-2", "HAR-3"]) store.request(k);
   await vi.advanceTimersByTimeAsync(30);
   expect(calls[2]).toEqual(["HAR-3"]);
});

it(`splits more than ${ISSUE_BATCH} keys into several calls`, async () => {
   const { api, calls } = fake({});
   const store = createIssueStore(api, { now: () => now });
   for (let n = 1; n <= ISSUE_BATCH + 3; n++) store.request(`HAR-${n}`);
   await vi.advanceTimersByTimeAsync(30);
   expect(calls.map((c) => c.length)).toEqual([ISSUE_BATCH, 3]);
});

it("maps no_access", async () => {
   const api = { lookupIssues: async () => [{ status: "no_access" } as LinearIssueEntry] };
   const store = createIssueStore(api, { now: () => now });
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(store.peek("HAR-1")).toEqual({ status: "no_access" });
});

it("marks keys unavailable when the lookup fails, backs off 5 s doubling to 60 s", async () => {
   const { api, calls, setFail } = fake({ "HAR-1": issue("HAR-1") });
   const store = createIssueStore(api, { now: () => now });
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   setFail(new CommandError("auth_required", "not connected"));
   store.request("HAR-2");
   now += 61_000;
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(store.peek("HAR-2")).toEqual({ status: "unavailable" });
   // An issue already shown stays shown.
   expect(store.peek("HAR-1")).toMatchObject({ status: "found" });
   store.request("HAR-2");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(2);
   // 5 s passed: retry; it fails again, so the next wait is 10 s.
   now += 5_000;
   store.request("HAR-2");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(3);
   now += 9_000;
   store.request("HAR-2");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(3);
   setFail(null);
   now += 1_000;
   store.request("HAR-2");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(4);
   expect(store.peek("HAR-2")).toEqual({ status: "missing" });
});

it("wakes listeners when an entry expires: a failed key is retried after the backoff, a found one refreshed", async () => {
   const { api, calls, setFail } = fake({ "HAR-1": issue("HAR-1") });
   // The fake timers' clock, so the wake timer and the TTLs agree.
   const store = createIssueStore(api);
   // As `useIssue` does: ask again at every change.
   const off = store.subscribe(() => store.request("HAR-1"));
   setFail(new Error("offline"));
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(store.peek("HAR-1")).toEqual({ status: "unavailable" });
   setFail(null);
   await vi.advanceTimersByTimeAsync(4_900);
   expect(calls).toHaveLength(1);
   await vi.advanceTimersByTimeAsync(200);
   expect(calls).toHaveLength(2);
   expect(store.peek("HAR-1")).toMatchObject({ status: "found" });
   await vi.advanceTimersByTimeAsync(ttls.openSecs * 1000 + 100);
   expect(calls).toHaveLength(3);
   // Nobody asks: an expired entry is not looked up on its own.
   off();
   await vi.advanceTimersByTimeAsync(ttls.openSecs * 1000 + 100);
   expect(calls).toHaveLength(3);
});

it("one backoff step per flush, however many of its batches fail", async () => {
   const { api, calls, setFail } = fake({});
   setFail(new Error("offline"));
   const store = createIssueStore(api, { now: () => now });
   for (let n = 1; n <= ISSUE_BATCH + 3; n++) store.request(`HAR-${n}`);
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(2);
   // Both batches wait 5 s, not 5 and 10.
   now += 5_000;
   for (let n = 1; n <= ISSUE_BATCH + 3; n++) store.request(`HAR-${n}`);
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(4);
   // The second failed flush: 10 s.
   now += 9_000;
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(4);
   now += 1_000;
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(5);
});

it("caps the backoff at 60 s", async () => {
   const { api, calls, setFail } = fake({});
   setFail(new Error("offline"));
   const store = createIssueStore(api, { now: () => now });
   for (let i = 0; i < 8; i++) {
      store.request("HAR-1");
      await vi.advanceTimersByTimeAsync(30);
      now += 60_000;
   }
   expect(calls).toHaveLength(8);
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   now += 59_000;
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(9);
});

it("clear drops the cache and notifies", async () => {
   const { api, calls } = fake({ "HAR-1": issue("HAR-1") });
   const store = createIssueStore(api, { now: () => now });
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   const seen = vi.fn();
   store.subscribe(seen);
   store.clear();
   expect(seen).toHaveBeenCalled();
   expect(store.peek("HAR-1")).toEqual({ status: "loading" });
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toHaveLength(2);
});

it("clear drops a reply to a lookup sent before it, and a request after it asks again", async () => {
   const answers: ((e: LinearIssueEntry[]) => void)[] = [];
   const calls: string[][] = [];
   const api = {
      lookupIssues: (keys: string[]) =>
         new Promise<LinearIssueEntry[]>((r) => {
            calls.push(keys);
            answers.push(r);
         }),
   };
   const store = createIssueStore(api, { now: () => now });
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toEqual([["HAR-1"]]);
   const v = store.version();
   store.clear();
   expect(store.version()).not.toBe(v);
   // Still in flight before the clear: a new request is sent, not skipped.
   store.request("HAR-1");
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toEqual([["HAR-1"], ["HAR-1"]]);
   const old = issue("HAR-1", "completed");
   answers[0]?.([{ status: "found", issue: old }]);
   await vi.advanceTimersByTimeAsync(0);
   expect(store.peek("HAR-1")).toEqual({ status: "loading" });
   const fresh = issue("HAR-1");
   answers[1]?.([{ status: "found", issue: fresh }]);
   await vi.advanceTimersByTimeAsync(0);
   expect(store.peek("HAR-1")).toEqual({ status: "found", issue: fresh });
});

it("clear drops a queued lookup", async () => {
   const { api, calls } = fake({});
   const store = createIssueStore(api, { now: () => now });
   store.request("HAR-1");
   store.clear();
   await vi.advanceTimersByTimeAsync(30);
   expect(calls).toEqual([]);
});

it("search: clear drops cached results and a search sent before it", async () => {
   let answer: (i: LinearIssue[]) => void = () => {};
   const calls: (string | null)[] = [];
   const api = {
      searchIssues: (query: string | null = null) =>
         new Promise<LinearIssue[]>((r) => {
            calls.push(query);
            answer = r;
         }),
      lookupIssues: async () => [],
   };
   const store = createIssueStore(api, { now: () => now });
   const search = createIssueSearch(api, store, { now: () => now });
   const pending = search.get("fix");
   search.clear();
   answer([issue("HAR-7")]);
   await pending;
   expect(search.peek("fix")).toBeUndefined();
   expect(store.peek("HAR-7")).toEqual({ status: "loading" });
   const next = search.get("fix");
   expect(calls).toEqual(["fix", "fix"]);
   answer([issue("HAR-8")]);
   await next;
   expect(search.peek("fix")).toEqual([issue("HAR-8")]);
   search.clear();
   expect(search.peek("fix")).toBeUndefined();
});

it("works against the mock transport", async () => {
   vi.useRealTimers();
   const store = createIssueStore(createSessionApi(new MockTransport([], []), "mock-s1"));
   const done = new Promise<void>((r) => store.subscribe(r));
   store.request("HAR-42");
   store.request("HAR-999");
   await done;
   expect(store.peek("HAR-42")).toMatchObject({
      status: "found",
      issue: { title: "Release v2026.12" },
   });
   expect(store.peek("HAR-999")).toEqual({ status: "missing" });
});

it("search: cached per query (case-insensitive), failures not cached, results seed the store", async () => {
   const calls: (string | null)[] = [];
   let fail = false;
   const found = issue("HAR-7", "completed");
   const api = {
      searchIssues: async (query: string | null = null) => {
         calls.push(query);
         if (fail) throw new Error("offline");
         return [found];
      },
      lookupIssues: async () => [],
   };
   const store = createIssueStore(api, { now: () => now });
   const search = createIssueSearch(api, store, { now: () => now });
   expect(search.peek(null)).toBeUndefined();
   await Promise.all([search.get(null), search.get(null)]);
   expect(await search.get("  ")).toEqual([found]);
   expect(calls).toEqual([null]);
   expect(store.peek("HAR-7")).toEqual({ status: "found", issue: found });
   fail = true;
   await expect(search.get(" Fix ")).rejects.toThrow();
   await expect(search.get("fix")).rejects.toThrow();
   expect(calls).toEqual([null, "Fix", "fix"]);
   now += 61_000;
   expect(search.peek(null)).toBeUndefined();
});

it("issueTtl matches the Host cache constants (shared with linear/issues.rs)", () => {
   expect(issueTtl(issue("A-1", "started"))).toBe(ttls.openSecs * 1000);
   expect(issueTtl(issue("A-1", "backlog"))).toBe(ttls.openSecs * 1000);
   expect(issueTtl(issue("A-1", "completed"))).toBe(ttls.doneSecs * 1000);
   expect(issueTtl(issue("A-1", "canceled"))).toBe(ttls.doneSecs * 1000);
   expect(issueTtl(null)).toBe(ttls.missingSecs * 1000);
});
