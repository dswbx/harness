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

   it("makes and copies html files as .html, notes as .md", async () => {
      const html = await notes.create("<p>Robin</p>", undefined, "html");
      expect(html).toMatch(/^canvas\/html-[a-z0-9]+\.html$/);
      const copy = await notes.copy(html);
      expect(copy).toMatch(/\.html$/);
      expect(copy).not.toBe(html);
      expect(panel(copy)).toBe("<p>Robin</p>");
      const md = await notes.copy(await notes.create("# Wren"));
      expect(md).toMatch(/^canvas\/note-[a-z0-9]+\.md$/);
      expect(panel(md)).toBe("# Wren");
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
   it("writes one file one write at a time, each with the hash the last one got", async () => {
      const api = createSessionApi(mock, sid);
      // A slow writer: each write waits until the test lets it through.
      const gates: (() => void)[] = [];
      const sent: { content: string; base: string }[] = [];
      const slow = new NoteFiles({
         ...api,
         panelSourceWrite: async (path, content, base) => {
            sent.push({ content, base: base ?? "" });
            await new Promise<void>((go) => gates.push(go));
            return api.panelSourceWrite(path, content, base);
         },
      });
      const path = await notes.create("");
      await slow.load([path]);
      slow.edit(path, "a");
      await vi.advanceTimersByTimeAsync(400);
      expect(sent.map((s) => s.content)).toEqual(["a"]);
      // The user types on while the first write runs: the next write waits for it.
      slow.edit(path, "ab");
      slow.edit(path, "abc");
      await vi.advanceTimersByTimeAsync(400);
      expect(sent).toHaveLength(1);
      gates.shift()!();
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]!.content).toBe("abc");
      expect(sent[1]!.base).not.toBe(sent[0]!.base);
      gates.shift()!();
      await slow.flush();
      expect(panel(path)).toBe("abc");
      expect(slow.get(path)).toMatchObject({ content: "abc", conflict: false, error: null });
      expect(sent).toHaveLength(2);
      slow.dispose();
   });

   it("flush waits for a write already running", async () => {
      const api = createSessionApi(mock, sid);
      let go = () => {};
      const slow = new NoteFiles({
         ...api,
         panelSourceWrite: async (path, content, base) => {
            await new Promise<void>((r) => {
               go = r;
            });
            return api.panelSourceWrite(path, content, base);
         },
      });
      const path = await notes.create("");
      await slow.load([path]);
      slow.edit(path, "x");
      await vi.advanceTimersByTimeAsync(400);
      let done = false;
      const flushed = slow.flush().then(() => {
         done = true;
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(done).toBe(false);
      go();
      await flushed;
      expect(panel(path)).toBe("x");
      slow.dispose();
   });
});
