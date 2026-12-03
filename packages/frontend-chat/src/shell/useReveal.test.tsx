import type { Reveal } from "@harness/api";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RevealTargets, rowOfSeq, slotOfPath, useReveal } from "./useReveal";

afterEach(cleanup);

const targets = (o: Partial<RevealTargets> = {}): RevealTargets => ({
   ready: true,
   mainThreadId: "main",
   mainRows: [],
   sideRows: () => [],
   jumpToRow: vi.fn(),
   openSideThread: vi.fn(),
   openPanel: vi.fn(),
   openPath: vi.fn(),
   ...o,
});

describe("rowOfSeq", () => {
   it("the last message row at or before the seq; other rows skipped", () => {
      const rows = ["e1", "group-tools", "e10", "e40"];
      expect(rowOfSeq(rows, 10)).toBe("e10");
      expect(rowOfSeq(rows, 25)).toBe("e10");
      expect(rowOfSeq(rows, 99)).toBe("e40");
      expect(rowOfSeq(rows, 0)).toBeNull();
   });
});

describe("slotOfPath", () => {
   it("the slot whose source is the file, with or without panels/", () => {
      const slots = [
         { id: "a", source: null },
         { id: "b", source: "notes.md" },
      ];
      expect(slotOfPath(slots, "panels/notes.md", "slot")).toBe("slot:b");
      expect(slotOfPath(slots, "notes.md", "slot")).toBe("slot:b");
      expect(slotOfPath(slots, "panels/other.md", "slot")).toBeNull();
   });
});

describe("useReveal", () => {
   it("a seq older than the loaded rows waits for the whole log, then jumps to its row", () => {
      // A cached fold shows only newer rows; the target is older than all of them.
      let t = targets({ ready: false, mainRows: ["e50", "e60"] });
      const reveal: Reveal = { nonce: 1, threadId: "main", seq: 12 };
      const { rerender } = renderHook((p: { t: RevealTargets }) => useReveal(reveal, p.t), {
         initialProps: { t },
      });
      expect(t.jumpToRow).not.toHaveBeenCalled();
      // The log is folded whole: the older rows are there now.
      t = targets({ ready: true, mainRows: ["e1", "e10", "e50", "e60"] });
      rerender({ t });
      expect(t.jumpToRow).toHaveBeenCalledTimes(1);
      expect(vi.mocked(t.jumpToRow).mock.calls[0]![0]).toBe("e10");
      // Same nonce: no second jump on new rows.
      const t2 = targets({ mainRows: ["e1", "e10", "e50", "e60", "e70"] });
      rerender({ t: t2 });
      expect(t2.jumpToRow).not.toHaveBeenCalled();
   });

   it("acts again on a new nonce", () => {
      const t = targets({ mainRows: ["e1", "e5"] });
      const { rerender } = renderHook((r: Reveal) => useReveal(r, t), {
         initialProps: { nonce: 1, seq: 1 },
      });
      rerender({ nonce: 2, seq: 6 });
      expect(vi.mocked(t.jumpToRow).mock.calls.map((c) => c[0])).toEqual(["e1", "e5"]);
   });

   it("a Side Thread message opens Side Chats on that thread", () => {
      const t = targets({ sideRows: () => ["e3"] });
      renderHook(() => useReveal({ nonce: 1, threadId: "side-1", seq: 4 }, t));
      expect(t.openSideThread).toHaveBeenCalledWith("side-1");
      expect(t.jumpToRow).not.toHaveBeenCalled();
   });

   it("a panel or a path opens at once, before the log is whole", () => {
      const t = targets({ ready: false });
      renderHook(() => useReveal({ nonce: 1, panel: "files" }, t));
      expect(t.openPanel).toHaveBeenCalledWith("files");
      const t2 = targets({ ready: false });
      renderHook(() => useReveal({ nonce: 1, path: "panels/notes.md" }, t2));
      expect(t2.openPath).toHaveBeenCalledWith("panels/notes.md");
   });

   it("no reveal: nothing", () => {
      const t = targets({ mainRows: ["e1"] });
      renderHook(() => useReveal(undefined, t));
      expect(t.jumpToRow).not.toHaveBeenCalled();
      expect(t.openPanel).not.toHaveBeenCalled();
   });
});
