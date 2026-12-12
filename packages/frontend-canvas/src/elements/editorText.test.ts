import {
   $createRangeSelection,
   $getRoot,
   $setSelection,
   createEditor,
   type LexicalEditor,
} from "lexical";
import { describe, expect, it } from "vitest";
import { normalizeRuns } from "../doc/runs";
import type { Run } from "../doc/schema";
import {
   $fillRuns,
   $formatOf,
   $readRuns,
   editorStateToRuns,
   setSize,
   sizeOfStyle,
   stepSize,
   toggleMark,
} from "./editorText";

const editor = () =>
   createEditor({
      onError: (e) => {
         throw e;
      },
   });
const runsToEditorState = (
   e: LexicalEditor,
   plain: string,
   runs: readonly Run[] | undefined,
   bold = false,
) => e.update(() => $fillRuns(plain, runs, bold), { discrete: true });
const read = (e: LexicalEditor) => editorStateToRuns(e.getEditorState());

/** Selects characters [from, to) of the first text node of the first paragraph. */
function select(e: LexicalEditor, from: number, to: number, toNode = 0) {
   e.update(
      () => {
         const text = $getRoot().getFirstDescendant()!;
         const sel = $createRangeSelection();
         sel.anchor.set(text.getKey(), from, "text");
         sel.focus.set((toNode ? text.getNextSibling()! : text).getKey(), to, "text");
         $setSelection(sel);
      },
      { discrete: true },
   );
}

describe("runs and the editor", () => {
   it("round-trips marks, sizes and line breaks", () => {
      const runs: Run[] = [
         { text: "Auth ", italic: true },
         { text: "service", bold: true, size: "xl" },
         { text: "\nline two ", underline: true, strike: true },
         { text: "end" },
      ];
      const plain = "Auth service\nline two end";
      const e = editor();
      runsToEditorState(e, plain, runs);
      const back = read(e);
      expect(back.plain).toBe(plain);
      // The line break takes the marks of the text before it.
      expect(normalizeRuns(back.runs)).toEqual([
         { text: "Auth ", italic: true },
         { text: "service\n", bold: true, size: "xl" },
         { text: "line two ", underline: true, strike: true },
         { text: "end" },
      ]);
   });

   it("keeps plain text plain, newlines included", () => {
      const e = editor();
      runsToEditorState(e, "a\n\nb", undefined);
      const back = read(e);
      expect(back.plain).toBe("a\n\nb");
      expect(normalizeRuns(back.runs)).toBeUndefined();
      e.getEditorState().read(() => expect($getRoot().getChildrenSize()).toBe(3));
   });

   it("loads and reads empty text", () => {
      const e = editor();
      runsToEditorState(e, "", undefined);
      expect(read(e)).toEqual({ plain: "", runs: [] });
      e.getEditorState().read(() => expect($getRoot().getChildrenSize()).toBe(1));
   });

   it("shows an element-wide bold weight on every run", () => {
      const e = editor();
      runsToEditorState(e, "ab\ncd", [{ text: "ab\n" }, { text: "cd", italic: true }], true);
      expect(read(e).runs).toEqual([
         { text: "ab\n", bold: true },
         { text: "cd", bold: true, italic: true },
      ]);
   });

   it("reads a size from the text style", () => {
      expect(sizeOfStyle("font-size: 30px;")).toBe("l");
      expect(sizeOfStyle("color: red; font-size:16px")).toBe("s");
      expect(sizeOfStyle("font-size: 17px;")).toBeUndefined();
      expect(sizeOfStyle("")).toBeUndefined();
   });

   it("keeps runs that cover all of the plain text", () => {
      const e = editor();
      const runs: Run[] = [{ text: "x", bold: true }, { text: " y\nz", size: "s" }, { text: "!" }];
      runsToEditorState(e, "x y\nz!", runs);
      const back = read(e);
      expect(back.plain).toBe("x y\nz!");
      expect(back.runs.map((r) => r.text).join("")).toBe(back.plain);
   });
});

describe("format of the selection", () => {
   it("tells on, mixed and off per mark, and the size", () => {
      const e = editor();
      runsToEditorState(e, "boldplain", [
         { text: "bold", bold: true, size: "l" },
         { text: "plain" },
      ]);
      select(e, 0, 4);
      expect(e.getEditorState().read(() => $formatOf("m"))).toMatchObject({
         bold: "on",
         italic: "off",
         size: "l",
      });
      // Over both runs: bold is mixed, the size too.
      select(e, 2, 2, 1);
      expect(e.getEditorState().read(() => $formatOf("m"))).toMatchObject({
         bold: "mixed",
         size: "mixed",
      });
   });

   it("returns null for a caret", () => {
      const e = editor();
      runsToEditorState(e, "abc", undefined);
      select(e, 1, 1);
      expect(e.getEditorState().read(() => $formatOf("m"))).toBeNull();
   });

   it("toggles a mark on the selection, mixed or off becomes on, on becomes off", () => {
      const e = editor();
      runsToEditorState(e, "abcdef", undefined);
      select(e, 1, 4);
      toggleMark(e, "bold");
      expect(normalizeRuns(read(e).runs)).toEqual([
         { text: "a" },
         { text: "bcd", bold: true },
         { text: "ef" },
      ]);
      toggleMark(e, "bold");
      expect(normalizeRuns(read(e).runs)).toBeUndefined();
   });

   it("sets and steps a size; the element's own size clears it", () => {
      const e = editor();
      runsToEditorState(e, "abcdef", undefined);
      select(e, 0, 3);
      setSize(e, "xl", "m");
      expect(normalizeRuns(read(e).runs)).toEqual([{ text: "abc", size: "xl" }, { text: "def" }]);
      stepSize(e, -1, "m");
      expect(normalizeRuns(read(e).runs)).toEqual([{ text: "abc", size: "l" }, { text: "def" }]);
      stepSize(e, 1, "m");
      stepSize(e, 1, "m");
      expect(normalizeRuns(read(e).runs)).toEqual([{ text: "abc", size: "xl" }, { text: "def" }]);
      setSize(e, "m", "m");
      expect(normalizeRuns(read(e).runs)).toBeUndefined();
   });
});

describe("$readRuns", () => {
   it("is empty on a fresh editor", () => {
      const e = editor();
      e.update(() => expect($readRuns()).toEqual({ plain: "", runs: [] }), { discrete: true });
   });
});
