import type { SearchHit } from "@harness/api";
import { describe, expect, it } from "vitest";
import { type Modifier, modifierOf, openHit } from "./openHit";
import { command, hit, session } from "./testData";
import type { HitKind, OverlayItem } from "./types";
import { toOverlayHit } from "./useSearch";

const MODS: Modifier[] = ["none", "meta", "alt"];
const hitItem = (o: Parameters<typeof hit>[0]): OverlayItem => ({
   kind: "hit",
   key: "h",
   hit: hit(o),
});

describe("openHit", () => {
   it("a Session: Enter and ⌥Enter show it, ⌘Enter opens a window", () => {
      const item: OverlayItem = { kind: "session", key: "s", session: session("s1") };
      expect(MODS.map((m) => openHit(item, m))).toEqual([
         { type: "select", sessionId: "s1" },
         { type: "window", sessionId: "s1" },
         { type: "select", sessionId: "s1" },
      ]);
   });

   it("a panel: opens it in its Session; ⌘ opens the Session's window", () => {
      const item: OverlayItem = {
         kind: "panel",
         key: "p",
         sessionId: "s1",
         panelId: "files",
         title: "Files",
      };
      expect(MODS.map((m) => openHit(item, m))).toEqual([
         { type: "select", sessionId: "s1", reveal: { panel: "files" } },
         { type: "window", sessionId: "s1" },
         { type: "select", sessionId: "s1", reveal: { panel: "files" } },
      ]);
   });

   it("a Command runs with any key", () => {
      const item: OverlayItem = { kind: "command", key: "c", command: command("settings") };
      for (const m of MODS) expect(openHit(item, m)).toEqual({ type: "command", id: "settings" });
   });

   const cases: [HitKind, Parameters<typeof hit>[0], unknown[]][] = [
      [
         "session",
         { kind: "session", seq: null, threadId: null },
         [
            { type: "select", sessionId: "s1" },
            { type: "window", sessionId: "s1" },
            { type: "select", sessionId: "s1" },
         ],
      ],
      [
         "user_message",
         { kind: "user_message", threadId: "side-1", seq: 7 },
         [
            { type: "select", sessionId: "s1", reveal: { threadId: "side-1", seq: 7 } },
            { type: "window", sessionId: "s1" },
            { type: "select", sessionId: "s1", reveal: { threadId: "side-1" } },
         ],
      ],
      [
         "agent_message",
         { kind: "agent_message", threadId: "main", seq: 42 },
         [
            { type: "select", sessionId: "s1", reveal: { threadId: "main", seq: 42 } },
            { type: "window", sessionId: "s1" },
            { type: "select", sessionId: "s1", reveal: { threadId: "main" } },
         ],
      ],
      [
         "panel",
         { kind: "panel", path: "panels/notes.md", seq: null, threadId: null },
         [
            { type: "select", sessionId: "s1", reveal: { path: "panels/notes.md" } },
            { type: "window", sessionId: "s1" },
            { type: "select", sessionId: "s1", reveal: { path: "panels/notes.md" } },
         ],
      ],
      [
         "terminal",
         { kind: "terminal", panel: "terminal", seq: null, threadId: null },
         [
            { type: "select", sessionId: "s1", reveal: { panel: "terminal" } },
            { type: "window", sessionId: "s1" },
            { type: "select", sessionId: "s1", reveal: { panel: "terminal" } },
         ],
      ],
      [
         "app",
         { kind: "app", panel: "app:web", seq: null, threadId: null },
         [
            { type: "select", sessionId: "s1", reveal: { panel: "app:web" } },
            { type: "window", sessionId: "s1" },
            { type: "select", sessionId: "s1", reveal: { panel: "app:web" } },
         ],
      ],
      [
         "shared_artifact",
         { kind: "shared_artifact", sessionId: null, path: "notes-a1b2c3" },
         [
            { type: "shared", id: "notes-a1b2c3" },
            { type: "shared", id: "notes-a1b2c3" },
            { type: "shared", id: "notes-a1b2c3" },
         ],
      ],
      [
         "task",
         { kind: "task", sessionId: null, path: "t-1" },
         [
            { type: "tasks", id: "t-1" },
            { type: "tasks", id: "t-1" },
            { type: "tasks", id: "t-1" },
         ],
      ],
   ];
   it.each(cases)("a %s hit with each key", (_kind, o, want) => {
      expect(MODS.map((m) => openHit(hitItem(o), m))).toEqual(want);
   });

   it("a hit with no Session (not a Shared Artifact or task) does nothing", () => {
      for (const m of MODS)
         expect(openHit(hitItem({ sessionId: null }), m)).toEqual({ type: "none" });
   });

   it("modifierOf: ⌘ (or Ctrl) first, then ⌥", () => {
      expect(modifierOf({ metaKey: true, altKey: true })).toBe("meta");
      expect(modifierOf({ metaKey: false, ctrlKey: true, altKey: false })).toBe("meta");
      expect(modifierOf({ metaKey: false, altKey: true })).toBe("alt");
      expect(modifierOf({ metaKey: false, altKey: false })).toBe("none");
   });

   it("every kind of core hit opens where it is (Enter)", () => {
      const base: SearchHit = {
         kind: "session",
         session_id: "s1",
         thread_id: null,
         seq: null,
         path: null,
         live: null,
         title: "t",
         snippet: "",
         title_ranges: [],
         snippet_ranges: [],
         ts_ms: 0,
         match: "body",
         more_in_session: 0,
      };
      const open = (o: Partial<SearchHit>) =>
         openHit({ kind: "hit", key: "k", hit: toOverlayHit({ ...base, ...o }) }, "none");
      expect(open({})).toEqual({ type: "select", sessionId: "s1" });
      expect(open({ kind: "user_message", thread_id: "main", seq: 3 })).toEqual({
         type: "select",
         sessionId: "s1",
         reveal: { threadId: "main", seq: 3 },
      });
      expect(open({ kind: "agent_message", thread_id: "main", seq: 9 })).toEqual({
         type: "select",
         sessionId: "s1",
         reveal: { threadId: "main", seq: 9 },
      });
      expect(open({ kind: "panel", path: "ports.md" })).toEqual({
         type: "select",
         sessionId: "s1",
         reveal: { path: "ports.md" },
      });
      expect(open({ kind: "terminal", live: { type: "Terminal", terminal_id: 1 } })).toEqual({
         type: "select",
         sessionId: "s1",
         reveal: { panel: "terminal" },
      });
      expect(open({ kind: "app_log", live: { type: "App", app_id: "web" } })).toEqual({
         type: "select",
         sessionId: "s1",
         reveal: { panel: "app:web" },
      });
      expect(open({ kind: "shared_artifact", session_id: null, path: "a1" })).toEqual({
         type: "shared",
         id: "a1",
      });
      expect(open({ kind: "task", session_id: null, path: "t1" })).toEqual({
         type: "tasks",
         id: "t1",
      });
   });
});
