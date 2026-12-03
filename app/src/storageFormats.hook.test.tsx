import { beforeEach, describe, expect, it, vi } from "vitest";
import { getImportedThemes, loadCachedThemes, setImportedThemes } from "./appearance/appearance";
import { PRESETS } from "./appearance/presets";
import { pushRecent, recentCommands } from "./command-overlay/recent";
import { saveAgent, savedAgent, savedChoice } from "./quick/startSession";

// Users have data under these keys: the stored text of each non-JSON format is pinned.
const mem = new Map<string, string>();
beforeEach(() => {
   mem.clear();
   vi.stubGlobal("localStorage", {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
   });
});

describe("stored text formats", () => {
   it("overlay.agent is the raw Agent id", () => {
      saveAgent("claude-acp");
      expect(mem.get("harness.overlay.agent")).toBe("claude-acp");
      expect(savedAgent()).toBe("claude-acp");
   });

   it("overlay.account is the raw account id; without one (an older build's) no account", () => {
      saveAgent("claude-acp", "work");
      expect(mem.get("harness.overlay.agent")).toBe("claude-acp");
      expect(mem.get("harness.overlay.account")).toBe("work");
      expect(savedChoice()).toEqual({ agentId: "claude-acp", accountId: "work" });
      mem.delete("harness.overlay.account");
      expect(savedChoice()).toEqual({ agentId: "claude-acp", accountId: null });
      saveAgent("codex-acp", "personal");
      saveAgent("claude-acp");
      expect(mem.has("harness.overlay.account")).toBe(false);
   });
});

describe("command overlay recent Commands", () => {
   it("is a JSON array of Command ids, newest first, at most five; bad text reads as none", () => {
      for (const id of ["a", "b", "c", "d", "e", "f", "b"]) pushRecent(id);
      expect(mem.get("harness.commandOverlay.recent")).toBe('["b","f","e","d","c"]');
      expect(recentCommands.get()).toEqual(["b", "f", "e", "d", "c"]);
      mem.set("harness.commandOverlay.recent", "{nope");
      expect(recentCommands.get()).toEqual([]);
      mem.set("harness.commandOverlay.recent", "[1,2]");
      expect(recentCommands.get()).toEqual([]);
   });
});

describe("imported themes cache", () => {
   it("unreadable text from another window keeps the themes in use", async () => {
      const t = { ...PRESETS.claude!, id: "user-x" } as never;
      await setImportedThemes({ "user-x": t });
      expect(Object.keys(getImportedThemes())).toEqual(["user-x"]);
      mem.set("harness.themes", "{nope");
      loadCachedThemes();
      expect(Object.keys(getImportedThemes())).toEqual(["user-x"]);
      mem.set("harness.themes", "{}");
      loadCachedThemes();
      expect(Object.keys(getImportedThemes())).toEqual([]);
   });
});
