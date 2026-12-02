import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoteFiles } from "./notes";

let mock: MockTransport;
let sid: string;
let notes: NoteFiles;

const panel = (path: string) => mock.panelFiles.get(sid)?.get(path);
const writes = () =>
   vi.mocked(mock.execute).mock.calls.filter(([c]) => c.type === "PanelSourceWrite").length;

beforeEach(async () => {
   vi.useFakeTimers({ shouldAdvanceTime: true });
   mock = new MockTransport([], []);
   vi.spyOn(mock, "execute");
   sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/garden",
      agentId: "codex",
      frontendId: "canvas",
   });
   notes = new NoteFiles(createSessionApi(mock, sid));
});

afterEach(() => {
   notes.dispose();
   vi.useRealTimers();
});

describe("NoteFiles", () => {
   it("makes a new file, never over an existing one", async () => {
      const path = await notes.create("# Hi");
      expect(path).toMatch(/^canvas\/note-[a-z0-9]+\.md$/);
      expect(panel(path)).toBe("# Hi");
      await expect(notes.create("other", path)).rejects.toThrow(/changed elsewhere/);
      expect(panel(path)).toBe("# Hi");
   });

   it("writes the user's edits after a pause, as one write", async () => {
      const path = await notes.create("");
      const before = writes();
      notes.edit(path, "a");
      notes.edit(path, "ab");
      expect(notes.get(path).content).toBe("ab");
      expect(panel(path)).toBe("");
      await vi.advanceTimersByTimeAsync(400);
      expect(panel(path)).toBe("ab");
      expect(writes()).toBe(before + 1);
   });

   it("follows the Agent's edits, and its edit wins over an unsaved one that conflicts", async () => {
      const path = await notes.create("one");
      await vi.waitFor(() => expect(notes.get(path).abs).toMatch(/panels\/canvas\//));
      const v = notes.get(path).version;
      mock.writePanelFile(sid, path, "two");
      await vi.waitFor(() => expect(notes.get(path).content).toBe("two"));
      expect(notes.get(path).version).toBe(v + 1);

      // The user types; the Agent writes before the edit is saved: the Agent's text stays.
      notes.edit(path, "mine");
      mock.panelFiles.get(sid)!.set(path, "agent");
      await vi.advanceTimersByTimeAsync(400);
      await vi.waitFor(() => expect(notes.get(path).content).toBe("agent"));
      expect(notes.get(path).conflict).toBe(true);
      expect(panel(path)).toBe("agent");
   });

   it("reports a missing file, and an edit makes it again", async () => {
      expect(notes.get("canvas/gone.md").status).toBe("loading");
      await vi.waitFor(() => expect(notes.get("canvas/gone.md").status).toBe("missing"));
      notes.edit("canvas/gone.md", "back");
      await vi.advanceTimersByTimeAsync(400);
      expect(panel("canvas/gone.md")).toBe("back");
      expect(notes.text("canvas/gone.md")).toBe("back");
   });
});
