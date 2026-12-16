import { useSyncExternalStore } from "react";
import { DEFAULT_STYLE, type Size, type StyleDefaults } from "../doc/look";
import type { Mark, MarkState } from "../doc/runs";
import type { PinAnchor } from "../doc/schema";

export type Tool =
   | "select"
   | "hand"
   | "rect"
   | "ellipse"
   | "text"
   | "arrow"
   | "line"
   | "area"
   | "comment"
   | "brace"
   | "frame"
   | PlaceTool;

/**
 * Tools that place one element: a click puts it at its default size centered on the point, a drag
 * puts it in the dragged box (at least its least size). Icon and Task place what their picker picked
 * (`UiState.armed`).
 */
export type PlaceTool = "note" | "terminal" | "diff" | "icon" | "task";
export const PLACE_TOOLS: ReadonlySet<Tool> = new Set<PlaceTool>([
   "note",
   "terminal",
   "diff",
   "icon",
   "task",
]);
export const isPlaceTool = (t: Tool): t is PlaceTool => PLACE_TOOLS.has(t);

/** What the Icon or Task tool places: an icon by name, a card for a task, or a new task's title. */
export type Armed = { icon: string } | { taskId: string } | { title: string };

/** An element in edit mode (label or text). `key`: its undo step; `created`: made for this edit. */
export type Editing = { id: string; key: string; created: boolean };

/** What the selected text in the rich editor has (the format bar shows it): each mark and the size. */
export type TextFormat = Record<Mark, MarkState> & {
   /** The size all selected text has; "mixed" when it differs; null: the element's own (unknown). */
   size: Size | "mixed" | null;
};

/** The rich editor of the element in edit mode, as the format bar uses it. */
export type RichHandle = {
   mark(mark: Mark): void;
   size(size: Size): void;
   /** Where the selection is on screen (else the text's box): the bar floats above it. */
   anchor(): DOMRect;
};

/**
 * What the side area shows: a new side chat not started yet (its composer, at `anchor`; `in`: the
 * subcanvas it is started in), the chat of a pin, the task panel of task `id` (ADR 0041), a new
 * comment not posted yet (`commentDraft`, like `draft`) or the thread of comment `id` (ADR 0049).
 * One at a time.
 */
export type SideOpen =
   | { kind: "draft"; anchor: PinAnchor; in?: string }
   | { kind: "pin"; id: string }
   | { kind: "task"; id: string }
   | { kind: "commentDraft"; anchor: PinAnchor; in?: string }
   | { kind: "comment"; id: string };

/** The board's state that is not in the document: tool, selection, edit mode, style defaults. */
export type UiState = {
   tool: Tool;
   selection: readonly string[];
   /** The Group the user drilled into (double-click): its members select one level down. */
   drill: string | null;
   editing: Editing | null;
   /** The selected text of the rich editor while the element is edited; null for a caret or no edit. */
   format: TextFormat | null;
   /** The element shown as a drop target while an arrow end is dragged. */
   hoverTarget: string | null;
   /**
    * The task card a dependency drag points at (ADR 0041): outlined blue, or red when the
    * dependency would make a loop (`loop`; a drop there does nothing).
    */
   depTarget: { id: string; loop: boolean } | null;
   /**
    * The selected Dependency Line (its edge id, `depLineId`). Not in `selection`: a line is not an
    * element. Selecting one clears the element selection, and selecting elements clears it.
    */
   depLine: string | null;
   style: StyleDefaults;
   /** The icon picker in the toolbar is open. */
   iconPicker: boolean;
   /** The task picker in the toolbar is open (the Task tool, ADR 0041). */
   taskPicker: boolean;
   /** What the Icon or Task tool places (picked in its picker); null for every other tool. */
   armed: Armed | null;
   /** Space is held: drag pans. */
   space: boolean;
   /** Shift is held: gestures constrain (square, 15° steps, one axis, aspect ratio). */
   shift: boolean;
   /** Bumped when a measured size changes, so arrows clip to the new size. */
   measureTick: number;
   /** The undo key of the drag or resize in progress: one undo step per gesture. */
   gesture: string | null;
   /** Elements an Agent just changed (or a receipt's Show): outlined in violet for a moment. */
   flash: readonly string[];
   side: SideOpen | null;
   /** Resolved side chats show their pins for now (the Finder opened one), as "Show resolved". */
   revealResolved: boolean;
   /** Files are dragged over the board. */
   fileOver: boolean;
   /** A short message over the board (a refused drop), cleared after a moment. */
   notice: string | null;
   /** The Finder panel is open. Not with the comments panel: opening one closes the other. */
   finder: boolean;
   /** The comments panel is open (ADR 0049). Not with the Finder. */
   comments: boolean;
   /** A resolved comment shown on the board while its card is open (the comments panel opened it). */
   revealComment: string | null;
   /** Side chats with replies the user has not seen: pin id to count (from `SideChats`). */
   unread: Readonly<Record<string, number>>;
   /** Pins whose side chat is resolved (from `SideChats`). */
   resolved: readonly string[];
   /** How often each html element was reloaded from the menu (a new count loads its frame again). */
   reloads: Readonly<Record<string, number>>;
   /** Link elements whose page is being read (`Board.fetchPreview`). */
   fetching: readonly string[];
   /** The collapsed frame shown over the board (`FrameOverlay`), or none. */
   openFrame: string | null;
   /** A marquee is being dragged: frames are picked only when it holds them whole (`BoardView`). */
   marquee: boolean;
   /** The selected link's "Edit link" popover is open (its toolbar, or the menu's Edit link…). */
   linkUrlOpen: boolean;
   /** The live link element (a Linear issue or a PR, `CanvasStore.liveLink`) whose preview is open (double-click or
    * Enter), or none. One at a time. */
   issuePreview: string | null;
   /** The preview was opened from the keyboard (Enter): the focus moves into it. */
   issuePreviewFocus: boolean;
};

export class UiStore {
   private state: UiState = {
      tool: "select",
      selection: [],
      drill: null,
      editing: null,
      format: null,
      hoverTarget: null,
      depTarget: null,
      depLine: null,
      style: DEFAULT_STYLE,
      iconPicker: false,
      taskPicker: false,
      armed: null,
      space: false,
      shift: false,
      measureTick: 0,
      gesture: null,
      flash: [],
      side: null,
      revealResolved: false,
      fileOver: false,
      notice: null,
      finder: false,
      comments: false,
      revealComment: null,
      unread: {},
      resolved: [],
      reloads: {},
      fetching: [],
      openFrame: null,
      marquee: false,
      linkUrlOpen: false,
      issuePreview: null,
      issuePreviewFocus: false,
   };
   private readonly listeners = new Set<() => void>();

   readonly subscribe = (l: () => void) => {
      this.listeners.add(l);
      return () => void this.listeners.delete(l);
   };

   readonly get = () => this.state;

   set(patch: Partial<UiState>) {
      const next = { ...this.state, ...patch };
      // The Finder and the comments panel share one place: the one opened last stays.
      if (patch.finder) next.comments = false;
      else if (patch.comments) next.finder = false;
      // A new side chat or comment belongs to the space it was started in (the board or a
      // subcanvas): when another subcanvas opens or it closes, by any path (close, expand, undo,
      // the Agent), it goes.
      const side = next.side;
      if (
         (side?.kind === "draft" || side?.kind === "commentDraft") &&
         (side.in ?? null) !== next.openFrame
      )
         next.side = null;
      // A revealed resolved comment hides again when its card closes.
      if (
         next.revealComment &&
         !(next.side?.kind === "comment" && next.side.id === next.revealComment)
      )
         next.revealComment = null;
      this.state = next;
      for (const l of this.listeners) l();
   }

   select(ids: readonly string[]) {
      const cur = this.state.selection;
      if (ids.length === cur.length && ids.every((id, i) => id === cur[i])) return;
      this.set({ selection: ids });
   }
}

export function useUi<T>(ui: UiStore, pick: (s: UiState) => T): T {
   return useSyncExternalStore(ui.subscribe, () => pick(ui.get()));
}
