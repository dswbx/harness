import { baseName } from "@harness/api";
import { FillFrame, HtmlFrame } from "@harness/frontend-kit/htmlFrame";
import type { NodeProps } from "@xyflow/react";
import { FileCode } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { useUi } from "../board/uiState";
import { type CanvasElement, COLORS } from "../doc/schema";
import type { NoteFile } from "../notes";
import { EmbedShell, useLive, usePanelFile } from "./EmbedNode";

/** The board's colors (`--cv-*`, light or dark), as CSS variables in the frame. */
export const CV_VARS = ["cv-sel", "cv-flash", ...COLORS.map((c) => `cv-${c}`)];

/** render_ui actions (`data-on-click`, `harness.run`) need the chat's runtime: not on the board. */
export const NO_ACTIONS =
   "render_ui actions do not run on the canvas: use harness.patch(ops) or harness.send(text).";

/** What shows instead of the live frame: off screen, zoomed far out, or the file not readable. */
function HtmlPlaceholder({ path, file }: { path: string; file?: NoteFile }) {
   return (
      <div className="flex h-full w-full items-center justify-center gap-2 overflow-hidden p-2 text-xs text-muted-foreground">
         <FileCode className="size-4 shrink-0" />
         <span className="truncate">
            {file?.status === "missing"
               ? `The file ${path} is missing.`
               : file?.status === "error"
                 ? file.error
                 : baseName(path)}
         </span>
      </div>
   );
}

/**
 * An `html` element: an HTML file in `panels/`, shown in the sandboxed frame of render_ui `Html`
 * (the kit's `HtmlFrame`), with the Session State bridge. Double-click (or Enter) enters interact
 * mode: the frame gets the pointer and keys; Escape or a click outside leaves. `frame: "none"`: no
 * card, the frame is see-through. `fit: "height"`: the element takes its content's height. Off
 * screen or zoomed far out, a placeholder replaces the frame.
 */
export function HtmlNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const store = board.store;
   const el = data.el as Extract<CanvasElement, { type: "html" }>;
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const reload = useUi(board.ui, (s) => s.reloads[id] ?? 0);
   const state = useSyncExternalStore(store.subscribeState, store.sessionState);
   const file = usePanelFile(store.notes, el.path);
   const live = useLive(el) || editing;
   const bare = el.frame === "none";
   // New content: the old errors are gone.
   // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the file's content changes (`hash`)
   useEffect(() => store.clearFrameErrors(id), [store, id, file.hash]);
   return (
      <EmbedShell
         id={id}
         selected={selected}
         frame={el.frame}
         version={file.version}
         className={bare ? undefined : "overflow-hidden"}
         minWidth={40}
         minHeight={24}
      >
         {file.status === "ready" && live ? (
            <FillFrame.Provider value>
               <HtmlFrame
                  key={reload}
                  html={file.content}
                  title={baseName(el.path)}
                  state={state}
                  patch={(ops) => store.api.patchState(ops)}
                  send={(text) => store.api.prompt(text)}
                  run={async () => {}}
                  checkActions={() => NO_ACTIONS}
                  report={(m) => store.reportFrameError(id, m)}
                  transparent={bare}
                  vars={CV_VARS}
                  // A card's border is 1px on each side.
                  onHeight={(px) => board.fitHeight(id, px + (bare ? 0 : 2))}
                  onEscape={board.stopEditing}
               />
            </FillFrame.Provider>
         ) : (
            <HtmlPlaceholder path={el.path} file={file} />
         )}
      </EmbedShell>
   );
}
