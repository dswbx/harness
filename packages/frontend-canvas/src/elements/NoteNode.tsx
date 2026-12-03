import { baseName } from "@harness/api";
import { Markdown } from "@harness/frontend-kit/markdown";
import { MarkdownEditor } from "@harness/frontend-kit/prompt";
import { cn, ScrollArea, Tooltip } from "@harness/ui";
import { type NodeProps, NodeResizer } from "@xyflow/react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { useUi } from "../board/uiState";
import type { CanvasElement } from "../doc/schema";
import type { NoteFile, NoteFiles } from "../notes";
import { HiddenHandle, resizeGesture, resizerLook } from "./nodeParts";

/** The note's file, kept current (the Agent's edits arrive through `panelSourceChanged`). */
function useNote(notes: NoteFiles, path: string): NoteFile {
   return useSyncExternalStore(notes.subscribe, () => notes.get(path));
}

/**
 * A `note` element: a Markdown file in `panels/`, drawn like the prompt box. Double-click (or Enter)
 * enters interact mode: the kit's Markdown editor, whose changes are written to the file. Outside
 * interact mode a cover takes the pointer, so the board drags and selects it like a shape.
 */
export function NoteNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as Extract<CanvasElement, { type: "note" }>;
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   const note = useNote(board.store.notes, el.path);
   const empty = note.status === "ready" && !note.content.trim();
   const body = useRef<HTMLDivElement>(null);
   const ready = editing && note.status !== "loading";
   // Interact mode puts the caret at the end of the text (the editor has no focus prop).
   // biome-ignore lint/correctness/useExhaustiveDependencies: once per entry, and after a reload (`version`)
   useEffect(() => {
      if (!ready) return;
      const frame = requestAnimationFrame(() => {
         const ed = body.current?.querySelector<HTMLElement>("[contenteditable='true']");
         if (!ed) return;
         ed.focus({ preventScroll: true });
         const sel = window.getSelection();
         sel?.selectAllChildren(ed);
         sel?.collapseToEnd();
      });
      return () => cancelAnimationFrame(frame);
   }, [ready, note.version]);
   return (
      <div
         className={cn(
            "flex h-full w-full flex-col rounded-2xl border bg-card p-3 transition-colors",
            editing ? "border-ring/60 shadow-overlay" : "shadow-sm dark:border-card",
            hover && "cv-drop-target",
         )}
      >
         <HiddenHandle />
         <div
            ref={body}
            className={cn("relative min-h-0 flex-1", editing && "nodrag nowheel nopan cursor-text")}
         >
            {ready ? (
               <ScrollArea className="h-full">
                  <div className="px-1 text-sm">
                     {/* A change from outside loads the editor again (`version`). */}
                     <MarkdownEditor
                        key={note.version}
                        initial={note.content}
                        label="Note"
                        placeholder="Write Markdown…"
                        onChange={(md) => board.store.notes.edit(el.path, md)}
                     />
                  </div>
               </ScrollArea>
            ) : (
               // Above the cover but without the pointer, except web links (`_blank`: they open outside the app; others
               // would navigate the app away). The rest of the note still drags and selects through the cover.
               <div className="pointer-events-none relative z-10 h-full overflow-hidden px-1 [&_a[target=_blank]]:pointer-events-auto [&_a]:[-webkit-user-drag:none]">
                  {note.status === "ready" && !empty && (
                     <Markdown html breaks className="text-sm">
                        {note.content}
                     </Markdown>
                  )}
                  {empty && <p className="text-sm text-muted-foreground/60">Empty note</p>}
                  {note.status === "missing" && (
                     <p className="text-sm text-muted-foreground">
                        The file {el.path} is missing. Type to make it again.
                     </p>
                  )}
                  {note.status === "error" && (
                     <p className="text-sm text-destructive">{note.error}</p>
                  )}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-linear-to-t from-card to-transparent" />
               </div>
            )}
            {/* Outside interact mode this layer takes the pointer: the board drags, selects and pans. */}
            {!editing && (
               <Tooltip
                  content={
                     <>
                        {baseName(el.path)}
                        <span className="text-muted-foreground"> · double-click to edit</span>
                     </>
                  }
               >
                  <div className="absolute inset-0" />
               </Tooltip>
            )}
         </div>
         {/* Only problems show under the text; the file name is in the tooltip. */}
         {((note.conflict && editing) || (note.error && note.status === "ready")) && (
            <div className="flex items-center gap-1 pt-1 text-xs">
               {note.conflict && editing && (
                  <span className="truncate px-1 text-amber-600 dark:text-amber-400">
                     Changed elsewhere, reloaded
                  </span>
               )}
               {note.error && note.status === "ready" && (
                  <Tooltip content={note.error}>
                     <span className="truncate px-1 text-destructive">Not saved</span>
                  </Tooltip>
               )}
            </div>
         )}
         <NodeResizer
            isVisible={selected && single && !editing}
            minWidth={160}
            minHeight={100}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
