import type { Reveal } from "@harness/api";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Artifact } from "../features/artifacts/artifacts";
import { type DockedPanels, NO_DOCKED } from "../features/renderUi/dockedPanels";
import { artifactOfPath, type RevealTargets, rowOfSeq, useOpenPath, useReveal } from "./useReveal";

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

/** A render_ui item with a panel file; made-up values. */
const panelArtifact = (o: Partial<Artifact>): Artifact => ({
   key: "ui:notes",
   kind: "ui",
   title: "Notes",
   sub: "Markdown",
   rowId: null,
   index: null,
   placement: "right",
   slotId: "notes",
   ts: 10,
   turn: 1,
   prompt: "",
   source: "{}",
   ui: null,
   file: "notes.md",
   ...o,
});

describe("artifactOfPath", () => {
   it("the artifact whose file it is, with or without panels/; the latest wins", () => {
      const old = panelArtifact({ key: "ui:old", slotId: "old" });
      const a = panelArtifact({});
      const list = [panelArtifact({ key: "ui:x", file: undefined }), old, a];
      expect(artifactOfPath(list, "panels/notes.md")).toBe(a);
      expect(artifactOfPath(list, "notes.md")).toBe(a);
      expect(artifactOfPath(list, "panels/other.md")).toBeNull();
      expect(artifactOfPath(list, "src/notes.ts")).toBeNull();
   });

   it("a docked one wins over a newer one that is not docked (no second panel for one file)", () => {
      const placed = panelArtifact({ key: "ui:placed", slotId: "placed" });
      const inline = panelArtifact({ key: "ui:inline" });
      expect(artifactOfPath([placed, inline], "notes.md", (a) => a === placed)).toBe(placed);
   });
});

describe("useOpenPath", () => {
   const setup = (artifacts: Artifact[], start: DockedPanels) => {
      let value = start;
      const open = vi.fn();
      const openFile = vi.fn();
      const update = vi.fn((f: (d: DockedPanels) => DockedPanels) => {
         value = f(value);
      });
      const hook = renderHook(() => useOpenPath(artifacts, { value, update }, open, openFile));
      return { hook, open, openFile, update, docked: () => value };
   };

   it("a docked panel's file opens that panel at once", () => {
      const t = setup([panelArtifact({})], NO_DOCKED);
      act(() => t.hook.result.current("panels/notes.md"));
      expect(t.open).toHaveBeenCalledWith({ id: "slot:notes" });
      expect(t.update).not.toHaveBeenCalled();
      expect(t.openFile).not.toHaveBeenCalled();
   });

   it("a panel the user closed is docked again, then opened; not the Files panel", () => {
      const t = setup([panelArtifact({})], { closed: { notes: 10 }, added: [] });
      act(() => t.hook.result.current("panels/notes.md"));
      expect(t.docked().closed).toEqual({});
      expect(t.open).toHaveBeenCalledWith({ id: "slot:notes" });
      expect(t.openFile).not.toHaveBeenCalled();
   });

   it("an inline panel (never docked) is added to the dock, then opened", () => {
      const t = setup([panelArtifact({ placement: "inline", rowId: "e3" })], NO_DOCKED);
      act(() => t.hook.result.current("notes.md"));
      expect(t.docked().added).toEqual(["ui:notes"]);
      expect(t.open).toHaveBeenCalledWith({ id: "slot:notes" });
      expect(t.openFile).not.toHaveBeenCalled();
   });

   it("a file no panel shows opens the Files panel", () => {
      const t = setup([panelArtifact({})], NO_DOCKED);
      act(() => t.hook.result.current("src/main.ts"));
      expect(t.openFile).toHaveBeenCalledWith("src/main.ts");
      expect(t.open).not.toHaveBeenCalled();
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

   it("a panel opens at once; a path waits for the whole log (its panel is in the artifacts then)", () => {
      const t = targets({ ready: false });
      renderHook(() => useReveal({ nonce: 1, panel: "files" }, t));
      expect(t.openPanel).toHaveBeenCalledWith("files");
      const reveal = { nonce: 1, path: "panels/notes.md" };
      const { rerender } = renderHook(({ t }) => useReveal(reveal, t), {
         initialProps: { t: targets({ ready: false }) },
      });
      const t2 = targets({ ready: true });
      expect(t2.openPath).not.toHaveBeenCalled();
      rerender({ t: t2 });
      expect(t2.openPath).toHaveBeenCalledWith("panels/notes.md");
   });

   it("no reveal: nothing", () => {
      const t = targets({ mainRows: ["e1"] });
      renderHook(() => useReveal(undefined, t));
      expect(t.jumpToRow).not.toHaveBeenCalled();
      expect(t.openPanel).not.toHaveBeenCalled();
   });
});
