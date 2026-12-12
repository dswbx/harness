import { isShortcutEvent, type ShortcutId } from "@harness/api";
import { cn } from "@harness/ui";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import {
   $createTextNode,
   $getRoot,
   $getSelection,
   $isRangeSelection,
   $selectAll,
   COMMAND_PRIORITY_HIGH,
   KEY_DOWN_COMMAND,
   PASTE_COMMAND,
} from "lexical";
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useBoard } from "../board/board";
import type { TextFormat } from "../board/uiState";
import { hasMarks, pasteLines, plainLines } from "../doc/pasteHtml";
import { MARKS } from "../doc/runs";
import type { Run } from "../doc/schema";
import { caretStart, retryEachFrame } from "./caret";
import type { RichEdit } from "./EditableText";
import {
   $fillRuns,
   $formatOf,
   $readRuns,
   editorStateToRuns,
   FORMAT,
   setSize,
   stepSize,
   toggleMark,
} from "./editorText";

const THEME = {
   text: {
      bold: "font-bold",
      italic: "italic",
      underline: "underline",
      strikethrough: "line-through",
      underlineStrikethrough: "[text-decoration-line:underline_line-through]",
   },
};

/** The canvas text keys (`canvas.format.*`), by what they do. */
const KEYS = [
   ["canvas.format.bold", "bold"],
   ["canvas.format.italic", "italic"],
   ["canvas.format.underline", "underline"],
   ["canvas.format.strike", "strike"],
] as const satisfies readonly [ShortcutId, string][];

/** Inserts pasted lines at the selection: the marks of the HTML, no other style. */
function $insertLines(lines: readonly (readonly Run[])[]) {
   const sel = $getSelection();
   if (!$isRangeSelection(sel)) return;
   lines.forEach((line, i) => {
      if (i > 0) sel.insertParagraph();
      for (const r of line) {
         if (!MARKS.some((m) => r[m])) {
            sel.insertText(r.text);
            continue;
         }
         const node = $createTextNode(r.text);
         for (const m of MARKS) if (r[m]) node.toggleFormat(FORMAT[m]);
         sel.insertNodes([node]);
      }
   });
}

/**
 * Everything the editor does beside typing: the caret on start, changes out (`rich.onChange`),
 * the selection's format and handle for the format bar, the format keys and paste.
 */
function EditorPlugin({ rich, style }: { rich: RichEdit; style?: CSSProperties }) {
   const [editor] = useLexicalComposerContext();
   const board = useBoard();
   const cur = useRef(rich);
   useLayoutEffect(() => {
      cur.current = rich;
   });

   // The text's own white space and wrapping (set by the element's class and style), not Lexical's.
   // biome-ignore lint/correctness/useExhaustiveDependencies: the style is read when the root is set
   useEffect(
      () =>
         editor.registerRootListener((root) => {
            if (!root) return;
            root.style.whiteSpace = (style?.whiteSpace as string | undefined) ?? "";
            root.style.wordBreak = "";
         }),
      [editor],
   );

   // The caret where the user double-clicked, else all selected; tried each frame until it shows.
   // biome-ignore lint/correctness/useExhaustiveDependencies: once, when editing starts
   useLayoutEffect(
      () =>
         retryEachFrame(() => {
            // Draws the first state now (it commits in a microtask): typing right away is not lost.
            editor.read(() => {});
            const root = editor.getRootElement();
            // No content yet (the root is not set): a selection now would be lost.
            if (!root?.firstChild) return false;
            root.focus({ preventScroll: true });
            const where = caretStart(root);
            if (where instanceof Range) {
               const sel = window.getSelection();
               sel?.removeAllRanges();
               sel?.addRange(where);
            } else
               editor.update(() => {
                  if (where === "all") $selectAll();
                  else $getRoot().selectEnd();
               });
            return document.activeElement === root;
         }),
      [],
   );

   // Changes out, and the selection's format for the bar.
   useEffect(() => {
      const ser = (r: { plain: string; runs: Run[] }) => JSON.stringify(r);
      // The first state is what was loaded: not a change.
      let seen: string | null = editor.getEditorState().isEmpty()
         ? null
         : ser(editor.getEditorState().read($readRuns));
      let shown: string | null = null;
      const unlisten = editor.registerUpdateListener(({ editorState }) => {
         const now = editorStateToRuns(editorState);
         const s = ser(now);
         if (seen === null) seen = s;
         else if (s !== seen) {
            seen = s;
            cur.current.onChange(now.plain, now.runs);
         }
         const f: TextFormat | null = editorState.read(() => $formatOf(cur.current.base));
         const fs = JSON.stringify(f);
         if (fs !== shown) {
            shown = fs;
            board.ui.set({ format: f });
         }
      });
      const unregister = board.registerRichEditor({
         mark: (m) => toggleMark(editor, m),
         size: (s) => setSize(editor, s, cur.current.base),
         anchor: () => {
            const root = editor.getRootElement();
            const sel = window.getSelection();
            if (root && sel?.rangeCount && !sel.isCollapsed && root.contains(sel.anchorNode)) {
               const r = sel.getRangeAt(0).getBoundingClientRect();
               if (r.width || r.height) return r;
            }
            return (root ?? document.body).getBoundingClientRect();
         },
      });
      return () => {
         unlisten();
         unregister();
         board.ui.set({ format: null });
      };
   }, [editor, board]);

   // The format keys (rebindable). The editor's own ⌘B, ⌘I and ⌘U are not left to run on another key.
   useEffect(
      () =>
         editor.registerCommand(
            KEY_DOWN_COMMAND,
            (e) => {
               const run = (fn: () => void) => {
                  e.preventDefault();
                  fn();
                  return true;
               };
               for (const [id, mark] of KEYS)
                  if (isShortcutEvent(e, id)) return run(() => toggleMark(editor, mark));
               if (isShortcutEvent(e, "canvas.format.sizeUp"))
                  return run(() => stepSize(editor, 1, cur.current.base));
               if (isShortcutEvent(e, "canvas.format.sizeDown"))
                  return run(() => stepSize(editor, -1, cur.current.base));
               const own = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
               if (own && ["b", "i", "u"].includes(e.key.toLowerCase())) return run(() => {});
               return false;
            },
            COMMAND_PRIORITY_HIGH,
         ),
      [editor],
   );

   // Paste keeps bold, italic, underline and strikethrough of HTML, no other style.
   useEffect(
      () =>
         editor.registerCommand(
            PASTE_COMMAND,
            (e) => {
               const dt = "clipboardData" in e ? e.clipboardData : null;
               if (!dt) return false;
               const html = dt.getData("text/html");
               const text = dt.getData("text/plain");
               // The HTML only for its marks (it loses white space); else the plain text as it is.
               const fromHtml = html ? pasteLines(html) : [];
               const lines = hasMarks(fromHtml) || !text ? fromHtml : plainLines(text);
               if (!lines.length) return false;
               e.preventDefault();
               editor.update(() => $insertLines(lines));
               return true;
            },
            COMMAND_PRIORITY_HIGH,
         ),
      [editor],
   );
   return null;
}

/**
 * The editor of the one element in edit mode (ADR 0048): Lexical with plain paragraphs, the four
 * marks and a size per piece, loaded from the element's text and runs. Looks as the text does when
 * not edited (same class and style). Keys stay in the text; Escape and Cmd+Enter (the board's
 * capture listener) leave it.
 */
export function RichEditor({
   value,
   runs,
   rich,
   className,
   style,
}: {
   value: string;
   runs?: readonly Run[];
   rich: RichEdit;
   className?: string;
   style?: CSSProperties;
}) {
   // Loaded once, when editing starts: the editor owns the text from then on.
   // biome-ignore lint/correctness/useExhaustiveDependencies: see above
   const config = useMemo(
      () => ({
         namespace: "canvas-text",
         theme: THEME,
         nodes: [],
         onError: (e: Error) => {
            throw e;
         },
         editorState: () => $fillRuns(value, runs, rich.bold),
      }),
      [],
   );
   return (
      <LexicalComposer initialConfig={config}>
         <RichTextPlugin
            contentEditable={
               <ContentEditable
                  spellCheck={false}
                  className={cn(
                     "nodrag nopan nowheel cursor-text select-text outline-none",
                     className,
                  )}
                  style={{ ...style, minWidth: 4, caretColor: "var(--foreground)" }}
                  onKeyDown={(e) => e.stopPropagation()}
               />
            }
            placeholder={null}
            ErrorBoundary={LexicalErrorBoundary}
         />
         <HistoryPlugin />
         <EditorPlugin rich={rich} style={style} />
      </LexicalComposer>
   );
}
