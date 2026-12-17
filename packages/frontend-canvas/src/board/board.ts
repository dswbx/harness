import {
   type AttachmentInput,
   errText,
   inTauri,
   openExternalUrl,
   revealPath,
   type TaskDepKind,
   wouldLoop,
} from "@harness/api";
import { createContext, useContext, useSyncExternalStore } from "react";
import { type Arrange, type ArrangeOpts, arrangeOps, canArrange, movedIds } from "../doc/arrange";
import { changedIds, countChanges } from "../doc/changes";
import { elementsHtml } from "../doc/clipHtml";
import { makeComment } from "../doc/comment";
import { fileElements, inputsOf, layoutAround } from "../doc/files";
import {
   canCollapse,
   captureOps,
   collapseOps,
   descendantEls,
   descendants,
   expandOps,
   FRAME_PAD,
   foldedMembers,
   framable,
   frameIdOf,
   frameMembers,
   placeCreates,
   refitOps,
   withMembers,
   wrapOps,
} from "../doc/frames";
import { arrowBounds, arrowGeo, bindable, type Sizes } from "../doc/geometry";
import {
   boundsOf,
   expandSelection,
   groupOps,
   groupsOf,
   selectedGroups,
   topGroup,
   ungroupOps,
} from "../doc/groups";
import { labelOp, linkSize, makeLink, showsAsChip, urlOp, webUrls } from "../doc/link";
import { FONT, STROKE, type StyleDefaults, styleOf } from "../doc/look";
import {
   DIFF_SIZE,
   ICON_SIZE,
   makeDiff,
   makeIcon,
   makeNote,
   makeShape,
   makeTaskCard,
   makeTerminal,
   NOTE_SIZE,
   PLACE_MIN,
   placedBox,
   TASK_CARD_SIZE,
   TERMINAL_SIZE,
   TEXT_PAD,
} from "../doc/make";
import { type Applied, applyOps, moved, type Op, OpError } from "../doc/ops";
import { htmlRuns } from "../doc/pasteHtml";
import { isMarker } from "../doc/pin";
import { linesHeight, type Mark, markPatch, richPatch } from "../doc/runs";
import {
   type ArrowEnd,
   type ArrowRoute,
   type CanvasDoc,
   type CanvasElement,
   type CommentElement,
   centerOf,
   type DiffScopeKind,
   isArrow,
   isBound,
   type LinkDisplay,
   type LinkElement,
   NO_TERMINAL,
   type PinAnchor,
   type Run,
} from "../doc/schema";
import { CanvasNotReady, type CanvasStore } from "../store";
import { boardOptionsStore } from "./boardOptions";
import { type CameraTarget, type SubView, Watched } from "./camera";
import {
   type ClipOrigin,
   clipOrigin,
   fromClipboard,
   oneCardPerTask,
   toClipboard,
} from "./clipboard";
import { depLineTasks, placeColumn, placeLeftOf } from "./deps";
import type { BoardTasks } from "./tasks";
import { type PlaceTool, type RichHandle, type Tool, UiStore } from "./uiState";

/** Element types with an edit (or interact) mode. */
const EDITABLE = new Set<CanvasElement["type"]>([
   "rect",
   "ellipse",
   "text",
   "note",
   "html",
   "terminal",
   "diff",
   "brace",
   "icon",
   "frame",
]);
/** The tallest an html element grows to with `fit: "height"`, in canvas px. */
const FIT_MAX = 4000;

/** How far a duplicate is moved from the copied elements, and a repeated paste from the one before. */
const PASTE_STEP = 24;
/** Quiet time before measured sizes are written to the document. */
const MEASURE_MS = 400;
/** How long elements an Agent changed stay outlined. */
const FLASH_MS = 3000;
/** How long a notice stays. */
const NOTICE_MS = 5000;
/** New elements in a subcanvas stay where they are when inside its view less this part of each side. */
const PLACE_MARGIN = 0.1;
/** How long a new task's card waits for the task to show in the task list (else it shows as deleted). */
const NEW_TASK_MS = 3000;

type Point = { x: number; y: number };
type Box = { x: number; y: number; w: number; h: number };

/** A style patch from the style panel: element style fields and arrow and text fields. */
export type StylePatch = Partial<StyleDefaults> & { bend?: number; route?: ArrowRoute };

/** A rect's or ellipse's icon fields (schema `shapeFields`). */
const SHAPE_ICON_FIELDS = ["icon", "iconAt", "iconPlace", "iconShape", "iconFill"] as const;

let gestures = 0;
/** A new undo key: everything recorded under it is one undo step. */
export const newGestureKey = (what: string) => `${what}:${++gestures}`;

/**
 * One board on screen: the Session's `CanvasStore` (the document, undo, persistence) and the UI
 * state around it. Every change goes through `apply`, as ops, so undo and writes work.
 */
/**
 * `ops` (placed in an open subcanvas) with each new subcanvas in them opened as a frame around its
 * content (`expandOps`): a subcanvas holds no subcanvas (ADR 0044), so a pasted or copied one opens.
 */
function opened(doc: CanvasDoc, ops: Op[]): Op[] {
   const cards = ops.flatMap((op) =>
      op.op === "create" && op.element.type === "frame" && op.element.collapsed
         ? [op.element.id]
         : [],
   );
   if (!cards.length) return ops;
   const out = [...ops];
   let cur = applyOps(doc, ops).doc;
   for (const id of cards) {
      const more = expandOps(cur, id);
      out.push(...more);
      cur = applyOps(cur, more).doc;
   }
   return out;
}

/** Exports the selection (nothing selected: the whole board) as an image. */
export type ImageExporter = {
   /** `whole`: the whole board, whatever is selected. */
   open(opts?: { whole?: boolean }): void;
   copy(): void;
   /** The export dialog is open (a closing menu must not take the focus back). */
   isOpen(): boolean;
};

export class Board {
   readonly ui = new UiStore();
   /** Sizes React Flow measured, by element id (a text's real height). */
   readonly sizes = new Map<string, { w: number; h: number }>();
   private measureTimer: ReturnType<typeof setTimeout> | undefined;
   /** The text last copied in this board. */
   private clip: string | null = null;
   /** The clip of the last cut: its first paste goes where the elements were. */
   private cutClip: string | null = null;
   /**
    * The last paste, for the cascade: `key` is what was pasted (copied elements) or where (files, a link), `step` how
    * many `PASTE_STEP`s it was moved, `spots` where its elements were placed.
    */
   private lastPaste: { key: string; step: number; spots: Map<string, Point> } | null = null;
   private flashTimer: ReturnType<typeof setTimeout> | undefined;
   private noticeTimer: ReturnType<typeof setTimeout> | undefined;
   /** Link elements whose page is being read (`fetchPreview`). */
   private readonly fetching = new Set<string>();

   /** The live task list (ADR 0041), kept current by the View: dependency changes read it. */
   tasks: Pick<BoardTasks, "list" | "byId"> = { list: [], byId: null };

   /** The cameras the View registered (`pushCamera`): the board's, and an open subcanvas's. */
   private readonly cameras: CameraTarget[] = [];
   /** The open subcanvas's view, set by its window: side chat pins inside it follow it. */
   readonly subView = new Watched<SubView | null>(null);
   /** Elements to show when subcanvas `frame` opens (`openFrame`); its camera takes them. */
   private openFocus: { frame: string; ids: string[] } | null = null;

   constructor(readonly store: CanvasStore) {}

   /** Outlines what an Agent changes, while the board is on screen; returns the stop. */
   watchAgent(): () => void {
      return this.store.onAgentChange((g) => {
         // The "Highlight Agent edits" option; a receipt's Show flashes on its own.
         if (boardOptionsStore.get().highlightEdits) this.flash(changedIds(countChanges(g.ops)));
      });
   }

   /** Shows the store's messages (a refused dependency change) over the board; returns the stop. */
   watchNotices(): () => void {
      return this.store.onNotice((text) => this.notify(text));
   }

   doc = (): CanvasDoc => this.store.getSnapshot().doc;

   find = (id: string): CanvasElement | undefined => this.doc().elements.find((e) => e.id === id);

   /**
    * Applies ops as one change. An op that no longer applies (the element went away, e.g. the file
    * changed outside) changes nothing: it is reported in the console, not thrown. A new element
    * lands in the frame it is made in (`placeCreates`).
    */
   apply(ops: Op[], opts: { undoKey?: string; undoable?: boolean } = {}): Applied | null {
      if (!ops.length) return null;
      try {
         return this.store.apply(this.place(ops), opts);
      } catch (e) {
         if (e instanceof OpError || e instanceof CanvasNotReady) {
            console.warn("canvas: change not applied:", e.message);
            return null;
         }
         throw e;
      }
   }

   // Selection, tools, edit mode

   /** `ids` plus the members of the Groups they select, as the drill level says (see `expandSelection`). */
   expand = (ids: readonly string[]): string[] =>
      expandSelection(this.doc(), ids, this.ui.get().drill);

   /**
    * Selects `ids` and, for each element in a Group, the whole Group. Drilling stays only while the
    * selection is inside the drilled Group: anything else (or nothing) resets it.
    */
   select = (ids: readonly string[]) => {
      if (this.ui.get().depLine) this.ui.set({ depLine: null });
      let drill = this.ui.get().drill;
      let sel = expandSelection(this.doc(), ids, drill);
      if (drill) {
         const inside = sel.length > 0 && sel.every((id) => this.groupsIncludes(id, drill!));
         if (!inside) {
            drill = null;
            sel = expandSelection(this.doc(), sel, null);
            this.ui.set({ drill });
         }
      }
      this.ui.select(sel);
   };

   private groupsIncludes(id: string, group: string): boolean {
      const el = this.find(id);
      return !!el && groupsOf(el).includes(group);
   }

   /**
    * Double-click on element `id` that is selected as part of a Group: drills in one level (selects the
    * next inner Group or the element itself). False when it is not in a Group at this level: the
    * double-click then does what it does on a loose element (edit, open).
    */
   drillIn = (id: string): boolean => {
      const el = this.find(id);
      if (!el) return false;
      const group = topGroup(el, this.ui.get().drill);
      if (!group) return false;
      this.stopEditing();
      this.ui.set({ drill: group });
      this.ui.select(expandSelection(this.doc(), [id], group));
      return true;
   };

   // Groups

   private groupable = () =>
      this.selected().filter((id) => {
         const e = this.find(id);
         return !e || !isMarker(e);
      });

   /** Whether the selection can be grouped (2 or more elements). */
   canGroup = () => this.groupable().length >= 2;

   /** Whether the selection has a Group to dissolve. */
   canUngroup = () => selectedGroups(this.doc(), this.selected(), this.ui.get().drill).length > 0;

   /** Groups the selection into a new Group (one undo step). */
   groupSelection = () => {
      const ids = this.groupable();
      if (ids.length < 2) return;
      try {
         const { ops } = groupOps(this.doc(), ids);
         this.stopEditing();
         if (this.apply(ops)) this.ui.set({ drill: null });
         this.select(ids);
      } catch (e) {
         if (!(e instanceof OpError)) throw e;
         this.notify(e.message);
      }
   };

   /**
    * Dissolves the Groups the selection selects (one level: a nested Group stays), as one undo step.
    * Usually that is the one outermost Group the selection shares; with several Groups selected, each.
    */
   ungroupSelection = () => {
      const ids = this.selected();
      let cur = this.doc();
      const ops: Op[] = [];
      for (const g of selectedGroups(cur, ids, this.ui.get().drill)) {
         const step = ungroupOps(cur, g);
         cur = applyOps(cur, step).doc;
         ops.push(...step);
      }
      if (!ops.length) return;
      this.stopEditing();
      this.apply(ops);
      this.select(ids);
   };

   setTool = (tool: Tool) => {
      this.stopEditing();
      this.ui.set({
         tool,
         armed: null,
         ...(tool === "select" ? {} : { selection: [], drill: null }),
      });
   };

   /** The Icon tool, placing icon `name` (picked in the icon picker). */
   armIcon = (name: string) => {
      this.setTool("icon");
      this.ui.set({ iconPicker: false, armed: { icon: name } });
   };

   /**
    * The Task tool, placing a card for task `taskId` (picked in the task picker). A task that has a
    * card already gets that card selected and shown instead (one card per task).
    */
   armTask = (taskId: string) => {
      const had = this.doc().elements.find((e) => e.type === "task" && e.taskId === taskId);
      if (had) {
         this.ui.set({ taskPicker: false, tool: "select", armed: null });
         return this.showCard(had.id);
      }
      this.setTool("task");
      this.ui.set({ taskPicker: false, armed: { taskId } });
   };

   /** The Task tool, placing a new task `title`: the task is made when its card is placed. */
   armNewTask = (title: string) => {
      this.setTool("task");
      this.ui.set({ taskPicker: false, armed: { title } });
   };

   /**
    * Places what place tool `tool` makes: centered on `at` at its default size (a click), or in the
    * dragged `box` (canvas px, at least its least size). Back to the select tool, with the new
    * element selected (a note in interact mode). Icon and Task place what they are armed with:
    * nothing when they are not.
    */
   placeAt = (tool: PlaceTool, at: Point, box?: Box): void => {
      const armed = this.ui.get().armed;
      this.ui.set({ tool: "select", armed: null });
      switch (tool) {
         case "note":
            void this.insertNote(at, box);
            return;
         case "terminal":
            void this.insertTerminal(at, box);
            return;
         case "diff":
            this.insertDiff(at, box);
            return;
         case "icon":
            if (armed && "icon" in armed) this.pickIcon(armed.icon, at, box);
            return;
         case "task": {
            // A card has a fixed size: a drag centers it in the dragged box.
            const c = box ? { x: box.x + box.w / 2, y: box.y + box.h / 2 } : at;
            if (armed && "taskId" in armed) this.addTaskCard(armed.taskId, c);
            else if (armed && "title" in armed) void this.createTaskCard(armed.title, c);
            return;
         }
      }
   };

   /**
    * Places icon `name` centered on `at` (canvas px), or in the square that fits the dragged `box`,
    * and selects it.
    */
   pickIcon = (name: string, at: Point, box?: Box) => {
      this.ui.set({ iconPicker: false });
      const half = ICON_SIZE / 2;
      const size = box ? Math.round(Math.max(box.w, box.h, PLACE_MIN.icon[0])) : ICON_SIZE;
      const at0 = box
         ? { x: Math.round(box.x), y: Math.round(box.y), size }
         : { x: Math.round(at.x - half), y: Math.round(at.y - half), size };
      const el = makeIcon(name, at0, this.ui.get().style);
      if (!this.apply([{ op: "create", element: el }])) return;
      this.ui.set({ tool: "select", armed: null });
      this.select([el.id]);
   };

   /** Sets `patch` on the selected elements of `types` (the style panel: facing, label place, icon). */
   setFields = (types: readonly CanvasElement["type"][], patch: Record<string, unknown>) => {
      const ops: Op[] = [];
      for (const id of this.selected()) {
         const el = this.find(id);
         if (!el || !types.includes(el.type)) continue;
         const changed = Object.fromEntries(
            Object.entries(patch).filter(([k, v]) => (el as Record<string, unknown>)[k] !== v),
         );
         if (Object.keys(changed).length) ops.push({ op: "update", id, patch: changed });
      }
      this.apply(ops);
   };

   /**
    * Sets style fields of the selected elements of `types`, merged into their style. Unlike
    * `applyStyle` it leaves the style for new elements as it is (e.g. an icon's fill).
    */
   setStyleFields = (types: readonly CanvasElement["type"][], patch: CanvasElement["style"]) => {
      const ops: Op[] = [];
      for (const id of this.selected()) {
         const el = this.find(id);
         if (!el || !types.includes(el.type)) continue;
         const style = el.style ?? {};
         const k = Object.entries(patch).filter(
            ([key, v]) => (style as Record<string, unknown>)[key] !== v,
         );
         if (k.length) ops.push({ op: "update", id, patch: { style: { ...style, ...patch } } });
      }
      this.apply(ops);
   };

   /** Removes the icon of the selected rects and ellipses, with its place and look. */
   removeShapeIcons = () => {
      const ops: Op[] = [];
      for (const id of this.selected()) {
         const el = this.find(id);
         if (!el || (el.type !== "rect" && el.type !== "ellipse")) continue;
         const unset = SHAPE_ICON_FIELDS.filter((k) => Object.hasOwn(el, k));
         if (unset.length) ops.push({ op: "update", id, patch: {}, unset });
      }
      this.apply(ops);
   };

   /**
    * Edit mode for a label or text, or interact mode for a note or terminal (its content takes the
    * pointer, wheel and keys; Escape (a terminal: ⌘Escape) or a click outside leaves). `key` and `created` when the edit
    * started with a new element.
    */
   startEditing(id: string, opts: { key?: string; created?: boolean } = {}) {
      const el = this.find(id);
      const chip = el?.type === "link" && showsAsChip(el);
      if (!el || !(EDITABLE.has(el.type) || isArrow(el) || chip)) return;
      if (this.ui.get().editing?.id === id) return;
      this.stopEditing();
      this.ui.set({
         editing: { id, key: opts.key ?? newGestureKey("edit"), created: !!opts.created },
         selection: [id],
      });
   }

   /**
    * What the element in edit mode does when edit mode ends (a link chip's text field: `save` keeps
    * its draft, else it is dropped). Set by the field while it is shown; returns its removal.
    */
   private leaveEdit: { id: string; leave: (save: boolean) => void } | null = null;
   onLeaveEdit(id: string, leave: (save: boolean) => void): () => void {
      const entry = { id, leave };
      this.leaveEdit = entry;
      return () => {
         if (this.leaveEdit === entry) this.leaveEdit = null;
      };
   }

   /**
    * Leaves edit mode. A text left empty is removed (and a new one leaves no undo step). `save`
    * false (Escape): a link chip's text field drops its draft.
    */
   stopEditing = (save = true) => {
      const editing = this.ui.get().editing;
      if (!editing) return;
      const leave = this.leaveEdit?.id === editing.id ? this.leaveEdit.leave : null;
      this.leaveEdit = null;
      leave?.(save);
      this.ui.set({ editing: null });
      const el = this.find(editing.id);
      if (el?.type === "text" && !el.text.trim()) {
         this.apply([{ op: "delete", ids: [el.id] }], { undoKey: editing.key });
         if (editing.created) this.store.dropUndo(editing.key);
         this.select(this.ui.get().selection.filter((id) => id !== el.id));
      }
   };

   /** One undo step per edit: the update of an edited element (`runs` in `unset` when they go). */
   private updateEdited(id: string, patch: Record<string, unknown>, unset?: string[]) {
      this.apply([{ op: "update", id, patch, ...(unset?.length ? { unset } : {}) }], {
         undoKey: this.ui.get().editing?.key,
      });
   }

   /**
    * Sets an edited text or label (one undo step per edit). The plain editor knows no runs: the
    * element's are removed (they would no longer match anyway).
    */
   setText(id: string, field: "text" | "label" | "name", value: string) {
      const el = this.find(id);
      this.updateEdited(id, { [field]: value }, el && "runs" in el ? ["runs"] : undefined);
   }

   /**
    * Sets an edited text or label from the rich editor (one undo step per edit): the plain text and
    * its `runs` (covering all of it) in one update (`richPatch`). Runs no longer needed are removed.
    */
   setRich(id: string, field: "text" | "label", text: string, runs: readonly Run[]) {
      const el = this.find(id);
      if (!el) return;
      const { patch, unset } = richPatch(el, runs);
      this.updateEdited(id, { [field]: text, ...patch }, unset);
   }

   /** The image export of the board on screen (`view/export`): its dialog, and a copy as PNG. */
   exporter: ImageExporter | null = null;
   registerExporter(x: ImageExporter): () => void {
      this.exporter = x;
      return () => {
         if (this.exporter === x) this.exporter = null;
      };
   }

   /** The rich editor of the element in edit mode (set while it is shown; the format bar drives it). */
   richEditor: RichHandle | null = null;
   registerRichEditor(handle: RichHandle): () => void {
      this.richEditor = handle;
      return () => {
         if (this.richEditor === handle) this.richEditor = null;
      };
   }

   /**
    * Sets (`on`) or clears a mark on all the text of the selected elements, one undo step (the style
    * panel's Text row). A `text` element's bold is its `weight`.
    */
   setMarks = (mark: Mark, on: boolean) => {
      const ops: Op[] = [];
      for (const id of this.selected()) {
         const el = this.find(id);
         const u = el && markPatch(el, mark, on);
         // Nothing to change (no text): no op, so no empty undo step.
         if (u && (Object.keys(u.patch).length || u.unset?.length))
            ops.push({ op: "update", id, patch: u.patch, ...(u.unset ? { unset: u.unset } : {}) });
      }
      if (ops.length) this.apply(ops);
   };

   /**
    * Create ops with `frameId` by place (`placeCreates`). While a subcanvas is open, new elements (a
    * copy, a paste, an insert, a frame) go in it, in the deepest frame in it by place; they are moved
    * to the middle of its view when they would land off screen (`camera`), so they show. `apply`
    * runs it; a gesture that needs the placed elements first (a new frame's capture) runs it too.
    */
   place(ops: Op[]): Op[] {
      const doc = this.doc();
      const f = doc.elements.find((e) => e.id === this.ui.get().openFrame);
      if (f?.type !== "frame" || !f.collapsed) return placeCreates(doc, ops);
      const made = (op: Op) => op.op === "create" && framable(op.element);
      const box = boundsOf(
         ops.flatMap((op) => (op.op === "create" && made(op) ? [op.element] : [])),
      );
      const cam = this.camera();
      if (!box || cam?.frame !== f.id) return opened(doc, placeCreates(doc, ops, f.id));
      // Off screen (or at its edge): moved to the middle of the view, so they show.
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const v = cam.visible();
      const mx = v.w * PLACE_MARGIN;
      const my = v.h * PLACE_MARGIN;
      const inView =
         cx >= v.x + mx && cx <= v.x + v.w - mx && cy >= v.y + my && cy <= v.y + v.h - my;
      if (inView) return opened(doc, placeCreates(doc, ops, f.id));
      const c = cam.center();
      const dx = Math.round(c.x - cx);
      const dy = Math.round(c.y - cy);
      const shifted = ops.map((op) =>
         op.op === "create" && made(op) ? { ...op, element: moved(op.element, dx, dy) } : op,
      );
      return opened(doc, placeCreates(doc, shifted, f.id));
   }

   // Selection actions

   /**
    * The selected ids still in the document and on view: not members hidden in a collapsed frame
    * (an undo, the Agent or a search can hide them while selected).
    */
   private selected(): string[] {
      const doc = this.doc();
      const ids = new Set(doc.elements.map((e) => e.id));
      const hidden = foldedMembers(doc, this.ui.get().openFrame);
      return this.ui.get().selection.filter((id) => ids.has(id) && !hidden.has(id));
   }

   /** The selection and the members of the frames in it (what a delete or a copy takes). */
   private selectedWithMembers = () => withMembers(this.doc(), this.selected());

   /** Deletes the selection; a frame goes with its members (see `removeFrame` to keep them). */
   deleteSelection = () => {
      const ids = this.selectedWithMembers();
      if (!ids.length) return;
      this.apply([{ op: "delete", ids }]);
      this.select([]);
   };

   reorder = (to: "front" | "back") => {
      const ids = this.selected();
      if (ids.length) this.apply([{ op: "reorder", ids, to }]);
   };

   /**
    * Selects every element on the board but pins (a side chat is not part of a selection's work)
    * and members of collapsed frames (not on the board); in the frame overlay, its members.
    */
   selectAll = () => {
      const doc = this.doc();
      const open = this.ui.get().openFrame;
      const folded = foldedMembers(doc);
      if (open)
         return this.select(doc.elements.flatMap((e) => (folded.get(e.id) === open ? [e.id] : [])));
      this.select(doc.elements.flatMap((e) => (isMarker(e) || folded.has(e.id) ? [] : [e.id])));
   };

   // Side chats

   /** Opens the composer of a new side chat pinned to `anchor`, in the open subcanvas if any. */
   startSideChat = (anchor: PinAnchor) => {
      this.stopEditing();
      const open = this.ui.get().openFrame;
      this.ui.set({
         side: { kind: "draft", anchor, ...(open ? { in: open } : {}) },
         tool: "select",
      });
   };

   /** A new side chat on the first selected element an arrow could bind to (not an arrow or pin). */
   sideChatOnSelection = () => {
      const el = this.selected()
         .map(this.find)
         .find((e) => e && bindable(e));
      if (el) this.startSideChat({ element: el.id });
   };

   /** Opens a pin's side chat. */
   openPin = (id: string) => this.ui.set({ side: { kind: "pin", id } });

   closeSide = () => {
      if (this.ui.get().side) this.ui.set({ side: null });
   };

   // Comments (ADR 0049)

   /** Opens the composer of a new comment on `anchor`, in the open subcanvas if any. */
   startComment = (anchor: PinAnchor) => {
      this.stopEditing();
      const open = this.ui.get().openFrame;
      this.ui.set({
         side: { kind: "commentDraft", anchor, ...(open ? { in: open } : {}) },
         tool: "select",
      });
   };

   /** A new comment on the first selected element an arrow could bind to (not an arrow or pin). */
   commentOnSelection = () => {
      const el = this.selected()
         .map(this.find)
         .find((e) => e && bindable(e));
      if (el) this.startComment({ element: el.id });
   };

   /** Opens comment `id`'s thread; `reveal`: shows it on the board while open, when resolved. */
   openComment = (id: string, reveal = false) =>
      this.ui.set({ side: { kind: "comment", id }, revealComment: reveal ? id : null });

   /**
    * Posts the first message of the comment being drafted: the comment goes on the board (one undo
    * step) and its thread opens. Null (nothing made) for an empty text or no draft.
    */
   postComment = (text: string): CommentElement | null => {
      const side = this.ui.get().side;
      if (side?.kind !== "commentDraft") return null;
      const c = makeComment(this.doc(), side.anchor, text, this.sizes, side.in ?? null);
      if (!c) return null;
      if (!this.apply([{ op: "create", element: c }], { undoKey: newGestureKey("comment") }))
         return null;
      this.openComment(c.id);
      return c;
   };

   /** Opens or closes the comments panel (the Finder closes). */
   toggleComments = () => this.ui.set({ comments: !this.ui.get().comments });

   // The task panel (ADR 0041)

   /** Opens task `taskId` in the side area (in place of a side chat). */
   openTask = (taskId: string) => {
      this.stopEditing();
      this.ui.set({ side: { kind: "task", id: taskId } });
   };

   /** Opens the task of element `id` when it is a task card. True when it did. */
   openTaskCard = (id: string): boolean => {
      const task = this.taskOf(id);
      if (task) this.openTask(task);
      return !!task;
   };

   /**
    * A card for task `taskId`, left of the open task's card (the panel's "Add to board"): one undo
    * step. A task that has a card already gets it selected.
    */
   placeTask = (taskId: string) => {
      const side = this.ui.get().side;
      const els = this.doc().elements;
      const had = els.find((e) => e.type === "task" && e.taskId === taskId);
      if (had) return this.showCard(had.id);
      const from =
         side?.kind === "task" && els.find((e) => e.type === "task" && e.taskId === side.id);
      if (from) this.placeTaskCards(from.id, [taskId]);
   };

   // Clipboard

   /** The clipboard text of the selection (null: nothing selected). */
   copy = (): string | null => {
      const text = toClipboard(this.doc(), this.selectedWithMembers(), this.origin());
      if (text) {
         this.clip = text;
         this.cutClip = null;
      }
      return text;
   };

   /** Copies the selection and deletes it (one undo step); its first paste goes back in place. */
   cut = (): string | null => {
      const text = this.copy();
      if (!text) return null;
      this.cutClip = text;
      this.deleteSelection();
      return text;
   };

   /** The text of the selection as HTML for other apps (null: none has text). */
   copyHtml = (): string | null =>
      elementsHtml(this.doc().elements.filter((e) => this.selectedWithMembers().includes(e.id)));

   /**
    * How many `PASTE_STEP`s to move a paste of `key`: one more than the last paste when that was the same `key` and its
    * elements all still sit where they were placed (so repeated pastes cascade, not stack), else `first`.
    */
   private pasteStep(key: string, first: number): number {
      const last = this.lastPaste;
      if (last?.key !== key || !last.spots.size) return first;
      for (const [id, at] of last.spots) {
         const el = this.find(id);
         if (!el || el.x !== at.x || el.y !== at.y) return first;
      }
      return last.step + 1;
   }

   private pasted(key: string, step: number, els: readonly CanvasElement[]) {
      this.lastPaste = { key, step, spots: new Map(els.map((e) => [e.id, { x: e.x, y: e.y }])) };
   }

   /** Pastes clipboard text; false when it is not elements of a board. Moved by a step from the copied elements, and
    * by one more per repeat while the last paste still sits there. */
   paste = (text: string): boolean => {
      const key = `elements:${text}`;
      const step = this.pasteStep(key, text === this.cutClip ? 0 : 1);
      const pasted = fromClipboard(text, PASTE_STEP * step);
      if (!pasted?.length) return false;
      // A task already on the board: its card is selected, not copied.
      const { els, existing } = oneCardPerTask(this.doc(), pasted);
      this.pasted(key, step, els);
      const from = clipOrigin(text);
      if (from && from.session !== this.store.sessionId)
         // Elements left out (files not copied) are not part of the cascade's last paste.
         void this.placeForeign(els, from, existing).then((placed) =>
            this.pasted(key, step, placed),
         );
      else void this.placeCopies(els, existing);
      return true;
   };

   /**
    * This board's Session and the text of the selected notes and html, for the clipboard: a board of
    * another Session cannot read this one's files. A note not read yet starts reading (a later copy
    * has it); pasted elsewhere it is empty.
    */
   private origin(): ClipOrigin {
      const texts: Record<string, string> = {};
      for (const id of this.selectedWithMembers()) {
         const e = this.find(id);
         if (e?.type !== "note" && e?.type !== "html") continue;
         const t = this.store.notes.text(e.path);
         if (t === undefined) this.store.notes.get(e.path);
         else texts[e.path] = t;
      }
      return { session: this.store.sessionId, texts };
   }

   /** Puts new elements on the board as one undo step and selects them, with `also` (cards already on the board). */
   private placeNew(copies: CanvasElement[], also: readonly string[] = []) {
      if (copies.length && !this.apply(copies.map((element) => ({ op: "create", element }))))
         return;
      this.ui.set({ tool: "select" });
      this.select([...copies.map((e) => e.id), ...also]);
   }

   /**
    * Elements copied on a board of another Session (ADR 0040): their files live there. A note or
    * html gets a new file made from the text the clipboard carries; images, files and link preview
    * images are copied over by the core. When those files cannot be copied (that Session or a file
    * is gone), images and files are left out and links show their web image.
    */
   private async placeForeign(
      els: CanvasElement[],
      from: ClipOrigin,
      also: readonly string[] = [],
   ): Promise<CanvasElement[]> {
      const paths = [
         ...new Set(
            els.flatMap((e) =>
               e.type === "image" || e.type === "file"
                  ? [e.path]
                  : e.type === "link" && e.preview?.imagePath
                    ? [e.preview.imagePath]
                    : [],
            ),
         ),
      ];
      const moved = new Map<string, string>();
      if (paths.length) {
         try {
            const added = await this.store.copyFilesFrom(from.session, paths);
            paths.forEach((p, i) => added[i] && moved.set(p, added[i]!.path));
         } catch (e) {
            this.notify(`The files could not be copied: ${errText(e)}`);
         }
      }
      let copies: CanvasElement[];
      try {
         copies = await Promise.all(
            els.map(async (e): Promise<CanvasElement | null> => {
               if (e.type === "note" || e.type === "html") {
                  const kind = e.type === "html" ? "html" : "md";
                  return {
                     ...e,
                     path: await this.store.notes.create(from.texts[e.path] ?? "", undefined, kind),
                  };
               }
               if (e.type === "image" || e.type === "file") {
                  const path = moved.get(e.path);
                  return path ? { ...e, path } : null;
               }
               if (e.type === "link" && e.preview?.imagePath) {
                  const { imagePath, ...rest } = e.preview;
                  const path = moved.get(imagePath);
                  return { ...e, preview: path ? { ...rest, imagePath: path } : rest };
               }
               return e;
            }),
         ).then((all) => all.filter((e): e is CanvasElement => e !== null));
      } catch (e) {
         this.notify(`The note could not be copied: ${errText(e)}`);
         return [];
      }
      // An arrow bound to an element left out would point at nothing: its end stays where it was.
      const kept = new Set(copies.map((e) => e.id));
      const byId = new Map(els.map((e) => [e.id, e]));
      const loose = (end: ArrowEnd): ArrowEnd => {
         if (!isBound(end) || kept.has(end.element)) return end;
         const gone = byId.get(end.element);
         return gone ? centerOf(gone) : { x: 0, y: 0 };
      };
      const placed = copies.map((e) =>
         isArrow(e) ? { ...e, from: loose(e.from), to: loose(e.to) } : e,
      );
      this.placeNew(placed, also);
      return placed;
   }

   /**
    * Puts copied elements on the board as one undo step and selects them, with `also` (cards already
    * on the board). A copied note (or html) gets a new file with a copy of the text first, so each
    * note is edited alone (undo keeps the file).
    */
   private placeCopies(els: CanvasElement[], also: readonly string[] = []): Promise<void> {
      const place = (copies: CanvasElement[]) => this.placeNew(copies, also);
      if (!els.some((e) => e.type === "note" || e.type === "html")) {
         place(els);
         return Promise.resolve();
      }
      return Promise.all(
         els.map(async (e) =>
            e.type === "note" || e.type === "html"
               ? { ...e, path: await this.store.notes.copy(e.path) }
               : e,
         ),
      ).then(place, (e) => this.notify(`The note could not be copied: ${errText(e)}`));
   }

   /**
    * A paste event's content: board elements from its text first (the board's own copy), else its
    * files, else a link when the text is one web URL alone, placed around `center` (moved a step
    * further per repeat at the same `center` while the last paste still sits there). Null when it has
    * none of these (the event is not ours); else resolves once the elements are on the board.
    */
   pasteFrom(
      text: string | undefined,
      files: readonly File[],
      center: Point,
      html?: string,
   ): Promise<void> | null {
      if (text && this.paste(text)) return Promise.resolve();
      const urls = files.length ? [] : webUrls(undefined, text);
      // HTML with marks is a text element; without marks it is a plain paste (nothing for us).
      const rich = !files.length && !urls.length && html ? htmlRuns(html) : null;
      if (!files.length && !urls.length && !rich) return null;
      const key = `at:${center.x},${center.y}`;
      const step = this.pasteStep(key, 0);
      const at = { x: center.x + PASTE_STEP * step, y: center.y + PASTE_STEP * step };
      if (files.length)
         return this.addFileList(files, at).then((els) => this.pasted(key, step, els));
      if (rich) {
         this.pasted(key, step, this.addRichText(rich.text, rich.runs, at));
         return Promise.resolve();
      }
      this.pasted(key, step, this.addLinks(urls, at));
      return Promise.resolve();
   }

   /** A text element of pasted rich text, left of `at` and centered on it vertically, selected (one undo step). */
   private addRichText(text: string, runs: readonly Run[], at: Point): CanvasElement[] {
      const st = this.ui.get().style;
      const made = makeShape("text", { x: at.x, y: at.y, w: 0, h: 0 }, st) as Extract<
         CanvasElement,
         { type: "text" }
      >;
      const { patch } = richPatch(made, runs);
      const h = Math.round(
         linesHeight(text, patch.runs as Run[] | undefined, made.fontSize) + TEXT_PAD.y * 2,
      );
      const el = { ...made, ...patch, y: Math.round(at.y - h / 2), h, text };
      if (!this.apply([{ op: "create", element: el }])) return [];
      this.stopEditing();
      this.ui.set({ tool: "select" });
      this.select([el.id]);
      return [el];
   }

   // Links: web pages, shown as a card with the page's preview or as a chip (ADR 0036)

   /** Link elements for `urls` around `at` (canvas px), as one undo step, selected; then their previews. Returns them. */
   addLinks(urls: readonly string[], at: Point): LinkElement[] {
      if (!urls.length) return [];
      const sizes = urls.map((url) => linkSize("card", undefined, this.store.liveLink(url)));
      const corners = layoutAround(sizes, at);
      const els = urls.map((url, i) =>
         makeLink(
            url,
            { x: corners[i]!.x + sizes[i]!.w / 2, y: corners[i]!.y + sizes[i]!.h / 2 },
            "card",
            "user",
            this.store.liveLink(url),
         ),
      );
      if (!this.apply(els.map((element) => ({ op: "create", element })))) return [];
      this.stopEditing();
      this.ui.set({ tool: "select" });
      this.select(els.map((e) => e.id));
      for (const e of els) void this.fetchPreview(e.id);
      return els;
   }

   /**
    * Reads the page of link `id` into the element (`CanvasStore.readLinkPreview`, also used for the
    * Agent's links) and tells the cards it is loading meanwhile. `fresh`: read the page again.
    */
   fetchPreview = async (id: string, fresh = false): Promise<void> => {
      if (this.find(id)?.type !== "link" || this.fetching.has(id)) return;
      this.fetching.add(id);
      this.ui.set({ fetching: [...this.fetching] });
      try {
         await this.store.readLinkPreview(id, fresh);
      } finally {
         this.fetching.delete(id);
         this.ui.set({ fetching: [...this.fetching] });
      }
   };

   /** Shows link `id` as a card or as a chip, at that look's size (one undo step). */
   setLinkDisplay = (id: string, display: LinkDisplay) => {
      const el = this.find(id);
      if (el?.type !== "link" || el.display === display) return;
      const { w, h } = linkSize(display, el.preview, this.store.liveLink(el.url));
      this.apply([
         {
            op: "update",
            id,
            patch: { display, w, h },
            ...(el.measured ? { unset: ["measured"] } : {}),
         },
      ]);
   };

   /** The link selected alone (the menu's link entries). */
   selectedLink(): LinkElement | null {
      const ids = this.selected();
      const el = ids.length === 1 ? this.find(ids[0]!) : undefined;
      return el?.type === "link" ? el : null;
   }

   /** Sets the text of link chip `id`; empty or blank text shows the short URL again (one undo step). */
   setLinkLabel = (id: string, text: string) => {
      const el = this.find(id);
      if (el?.type !== "link") return;
      const op = labelOp(el, text);
      if (op) this.apply([op]);
   };

   /** Sets the chip icon of link `id`: `favicon`, `none` or a Lucide name (one undo step). */
   setLinkIcon = (id: string, icon: string) => {
      const el = this.find(id);
      if (el?.type !== "link" || el.icon === icon) return;
      this.apply([{ op: "update", id, patch: { icon } }]);
   };

   /**
    * Points link `id` at the page `text` as one undo step: the old preview goes and the new page is
    * read. `label` and `icon` stay unless `freshText`. False when `text` is not a web URL (nothing changes).
    */
   setLinkUrl = (id: string, text: string, freshText = false): boolean => {
      const el = this.find(id);
      if (el?.type !== "link") return false;
      const op = urlOp(el, text, freshText);
      if (op === "invalid") return false;
      if (op && this.apply([op]) && op.op === "update" && "url" in op.patch)
         void this.fetchPreview(id, true);
      return true;
   };

   /**
    * Opens the preview of link `id` when it shows live (`CanvasStore.liveLink`): a Linear issue's while Linear is
    * connected (ADR 0045), or a PR's while `gh` is signed in; closes any other. False when it is not one (the caller
    * does what it does otherwise).
    */
   openIssuePreview = (id: string, keyboard = false): boolean => {
      const el = this.find(id);
      if (el?.type !== "link" || !this.store.liveLink(el.url)) return false;
      this.stopEditing();
      const ui = this.ui.get();
      if (ui.issuePreview !== id || ui.issuePreviewFocus !== keyboard)
         this.ui.set({ issuePreview: id, issuePreviewFocus: keyboard });
      return true;
   };

   /** Closes the issue or PR preview (of link `id` only, when given). */
   closeIssuePreview = (id?: string) => {
      const open = this.ui.get().issuePreview;
      if (open && (!id || open === id))
         this.ui.set({ issuePreview: null, issuePreviewFocus: false });
   };

   /** Opens link `id` in the default browser. */
   openLink = (id: string) => {
      const el = this.find(id);
      if (el?.type !== "link") return;
      openExternalUrl(el.url, (e) => this.notify(`Could not open the link: ${errText(e)}`));
   };

   // Files: images and other files, copied into the Session by the core

   /** Files from an HTML5 drop or a paste, placed around `at` (canvas px). Resolves to the elements placed. */
   addFileList = async (files: readonly File[], at: Point): Promise<CanvasElement[]> => {
      let inputs: AttachmentInput[];
      try {
         inputs = await inputsOf(files);
      } catch (e) {
         this.notify(errText(e));
         return [];
      }
      return this.addFiles(inputs, at);
   };

   /**
    * Copies files into the Session and places them around `at` (canvas px), as one undo step, and
    * selects them. A refused file (too large) refuses all and shows why. Resolves to the elements placed.
    */
   addFiles = async (inputs: AttachmentInput[], at: Point): Promise<CanvasElement[]> => {
      if (!inputs.length) return [];
      try {
         const els = fileElements(await this.store.addFiles(inputs), at);
         if (!this.apply(els.map((element) => ({ op: "create", element })))) return [];
         this.stopEditing();
         this.ui.set({ tool: "select" });
         this.select(els.map((e) => e.id));
         return els;
      } catch (e) {
         this.notify(`The files could not be added: ${errText(e)}`);
         return [];
      }
   };

   // Notes and terminals, inserted from the toolbar

   /**
    * A new note at `at` (canvas px): its Markdown file is made in `panels/` first, then the element
    * (one undo step; undo keeps the file), in interact mode.
    */
   insertNote = async (at: Point, box?: Box): Promise<void> => {
      let path: string;
      try {
         path = await this.store.notes.create("");
      } catch (e) {
         return this.notify(`The note could not be made: ${errText(e)}`);
      }
      const el = { ...makeNote(path, at), ...placedBox(at, NOTE_SIZE, PLACE_MIN.note, box) };
      if (!this.apply([{ op: "create", element: el }])) return;
      this.ui.set({ tool: "select" });
      this.startEditing(el.id);
   };

   /**
    * Cards for the tasks `taskIds`, placed left of the card `cardId` ("+N not on board", ADR 0041):
    * one undo step; the new cards are selected.
    */
   placeTaskCards = (cardId: string, taskIds: readonly string[]) => {
      const cards = placeLeftOf(this.doc(), cardId, taskIds, this.sizes);
      const ops: Op[] = cards.map((element) => ({ op: "create", element }));
      if (!this.apply(ops, { undoKey: newGestureKey("tasks") })) return;
      this.ui.set({ tool: "select" });
      this.select(cards.map((e) => e.id));
      // Far left of the card they may be off screen.
      this.reveal(cards.map((e) => e.id));
   };

   /**
    * Linear links for the related issues of link `linkId` that have no link ("+N not on board",
    * ADR 0045): `left` (parent, blockers) in one column left of it, `right` (sub-issues) right of
    * it, as issue cards. One undo step; the new links are selected and shown, then read as pasted.
    */
   placeIssueLinks = (
      linkId: string,
      left: readonly { url: string }[],
      right: readonly { url: string }[],
   ) => {
      const size = linkSize("card", undefined, "issue");
      const column = (refs: readonly { url: string }[], side: "left" | "right") =>
         placeColumn(this.doc(), linkId, refs.length, size, this.sizes, side).map((p, i) => ({
            ...makeLink(refs[i]!.url, { x: 0, y: 0 }, "card", "user", "issue"),
            x: Math.round(p.x),
            y: Math.round(p.y),
         }));
      const els = [...column(left, "left"), ...column(right, "right")];
      if (!els.length) return;
      const ops: Op[] = els.map((element) => ({ op: "create", element }));
      if (!this.apply(ops, { undoKey: newGestureKey("links") })) return;
      this.stopEditing();
      this.ui.set({ tool: "select" });
      this.select(els.map((e) => e.id));
      this.reveal(els.map((e) => e.id));
      for (const e of els) void this.fetchPreview(e.id);
   };

   // The Task tool (ADR 0041)

   /** Selects element `id` alone and brings it on screen. */
   private showCard(id: string) {
      this.stopEditing();
      this.select([id]);
      this.reveal([id]);
   }

   /**
    * A card for task `taskId` centered on `at` (canvas px, the middle of the view), selected: one
    * undo step. A task that has a card already gets that card selected and shown (one card per task).
    * Closes the task picker. Returns the card's id.
    */
   addTaskCard = (taskId: string, at: Point): string | null => {
      this.ui.set({ taskPicker: false, tool: "select" });
      const had = this.doc().elements.find((e) => e.type === "task" && e.taskId === taskId);
      if (had) {
         this.showCard(had.id);
         return had.id;
      }
      const [w, h] = TASK_CARD_SIZE;
      // A card added before at the same spot (the view did not move): this one goes a step down right.
      let x = Math.round(at.x - w / 2);
      let y = Math.round(at.y - h / 2);
      const taken = (px: number, py: number) =>
         this.doc().elements.some((e) => e.type === "task" && e.x === px && e.y === py);
      for (let i = 0; i < 20 && taken(x, y); i++) {
         x += PASTE_STEP;
         y += PASTE_STEP;
      }
      const el = makeTaskCard(taskId, x, y);
      if (!this.apply([{ op: "create", element: el }])) return null;
      this.stopEditing();
      this.select([el.id]);
      return el.id;
   };

   /**
    * A new task `title` (this Session is its origin), then its card centered on `at` (`addTaskCard`).
    * The card waits until the task list has the task, so it does not show as deleted first.
    */
   createTaskCard = async (title: string, at: Point): Promise<string | null> => {
      this.ui.set({ taskPicker: false, tool: "select" });
      let id: string;
      try {
         id = (await this.store.api.createTask({ title })).id;
      } catch (e) {
         this.notify(`The task could not be made: ${errText(e)}`);
         return null;
      }
      await this.inTaskList(id);
      return this.addTaskCard(id, at);
   };

   /** Resolves once the window's task list has task `id`, or after `NEW_TASK_MS`. */
   private inTaskList(id: string): Promise<void> {
      const list = this.store.api.taskStore;
      const has = () => !!list.peek()?.some((t) => t.id === id);
      if (has()) return Promise.resolve();
      return new Promise((resolve) => {
         let off: (() => void) | undefined;
         let timer: ReturnType<typeof setTimeout> | undefined;
         const done = () => {
            clearTimeout(timer);
            off?.();
            resolve();
         };
         timer = setTimeout(done, NEW_TASK_MS);
         off = list.subscribe(() => {
            if (has()) done();
         });
      });
   }

   // Dependencies between task cards (ADR 0041): changed in the task store, drawn from its deps.

   /** The task of task card `id`, or null. */
   private taskOf(id: string): string | null {
      const el = this.find(id);
      return el?.type === "task" ? el.taskId : null;
   }

   /**
    * What a dependency from card `from` to element `to` would be: null unless `to` is another task
    * card and both tasks exist; `loop` when it would make a loop (the task store refuses it).
    */
   depTarget(from: string, to: string | null): { id: string; loop: boolean } | null {
      const a = this.taskOf(from);
      const b = to && to !== from ? this.taskOf(to) : null;
      const byId = this.tasks.byId;
      if (!a || !b || !byId?.has(a) || !byId.has(b)) return null;
      return { id: to!, loop: wouldLoop(this.tasks.list, b, a) };
   }

   /**
    * Makes the task of card `to` wait on the task of card `from` (`kind`), or changes the kind of
    * that dependency: one undo step. A loop is refused with a notice. Resolves to whether the task
    * store took the change.
    */
   linkCards = async (from: string, to: string, kind: TaskDepKind): Promise<boolean> => {
      const t = this.depTarget(from, to);
      if (!t) return false;
      if (t.loop) {
         this.notify("That dependency would make a loop.");
         return false;
      }
      return this.changeDep(this.taskOf(to)!, this.taskOf(from)!, kind);
   };

   /**
    * Sets task `taskId`'s dependency on `dep` to `kind` (null: removes it) as one undo step. The
    * store applies it to the task's current deps, not to the list this board last saw.
    */
   private changeDep(taskId: string, dep: string, kind: TaskDepKind | null): Promise<boolean> {
      return this.store.changeDeps([{ taskId, dep, kind }]);
   }

   /** Selects the Dependency Line `id` (an edge id) alone, or none. */
   selectDepLine = (id: string | null) => {
      const ui = this.ui.get();
      if (ui.depLine === id && (!id || !ui.selection.length)) return;
      if (id) this.stopEditing();
      this.ui.set(id ? { depLine: id, selection: [], drill: null } : { depLine: null });
   };

   /** Gives the selected Dependency Line kind `kind` (one undo step). */
   setDepLineKind = (kind: TaskDepKind) => {
      const line = depLineTasks(this.ui.get().depLine ?? "");
      if (line) void this.changeDep(line.to, line.from, kind);
   };

   /** A new diff element of the Workspace's uncommitted changes at `at` (or in `box`), selected. */
   insertDiff = (at: Point, box?: Box) => {
      const el = { ...makeDiff(at), ...placedBox(at, DIFF_SIZE, PLACE_MIN.diff, box) };
      if (!this.apply([{ op: "create", element: el }])) return;
      this.stopEditing();
      this.ui.set({ tool: "select", armed: null });
      this.select([el.id]);
   };

   /**
    * Diff element `id` shows `scope` (`commit`: the commit's sha and its short sha and subject):
    * one undo step.
    */
   setDiffScope = (id: string, scope: DiffScopeKind, commit?: { sha: string; title: string }) => {
      if (scope === "commit" && commit)
         this.apply([{ op: "update", id, patch: { scope, sha: commit.sha, title: commit.title } }]);
      else this.apply([{ op: "update", id, patch: { scope }, unset: ["sha", "title"] }]);
   };

   /** Removes the selected Dependency Line's dependency from the task store (one undo step). */
   removeDepLine = () => {
      const line = depLineTasks(this.ui.get().depLine ?? "");
      if (!line) return;
      this.ui.set({ depLine: null });
      void this.changeDep(line.to, line.from, null);
   };

   /** A new terminal at `at` (canvas px): a new Terminal tab of the Session, shown on the board. */
   insertTerminal = async (at: Point, box?: Box): Promise<void> => {
      let id: number;
      try {
         id = await this.store.api.terminalOpen();
      } catch (e) {
         return this.notify(`The terminal could not be opened: ${errText(e)}`);
      }
      const el = {
         ...makeTerminal(id, at),
         ...placedBox(at, TERMINAL_SIZE, PLACE_MIN.terminal, box),
      };
      if (!this.apply([{ op: "create", element: el }])) return;
      this.stopEditing();
      this.ui.set({ tool: "select" });
      this.select([el.id]);
   };

   /**
    * A terminal element gets a new tab: when it has none (a copy, or the tab is gone: tabs live while
    * the app runs, archive ends them) or from the menu's Restart shell (a stuck shell). The old tab
    * closes. Not an undo step: undo would bring back the dead tab.
    */
   restartTerminal = async (id: string): Promise<void> => {
      const old = this.find(id);
      try {
         const terminalId = await this.store.api.terminalOpen();
         this.apply([{ op: "update", id, patch: { terminalId } }], { undoable: false });
      } catch (e) {
         this.notify(`The terminal could not be opened: ${errText(e)}`);
         return;
      }
      // The old tab's shell ends (a stuck one too); a tab that is already gone is a no-op.
      if (old?.type === "terminal" && old.terminalId !== NO_TERMINAL)
         this.store.api.terminalClose(old.terminalId).catch(() => {});
   };

   /** The terminal selected alone (the menu's Restart shell). */
   selectedTerminal(): Extract<CanvasElement, { type: "terminal" }> | null {
      const ids = this.selected();
      const el = ids.length === 1 ? this.find(ids[0]!) : undefined;
      return el?.type === "terminal" ? el : null;
   }

   /** The file or image selected alone (the menu's Open and Show in Finder). */
   selectedFile(): Extract<CanvasElement, { type: "file" | "image" }> | null {
      const ids = this.selected();
      const el = ids.length === 1 ? this.find(ids[0]!) : undefined;
      return el && (el.type === "file" || el.type === "image") ? el : null;
   }

   /** Opens a file or image element's file in its default app. */
   openFile = (id: string) => {
      const el = this.find(id);
      if (el?.type !== "file" && el?.type !== "image") return;
      this.store
         .openFile(el.path)
         .catch((e) => this.notify(`Could not open ${el.path}: ${errText(e)}`));
   };

   /** Shows a file or image element's file in Finder (the app only). */
   revealFile = (id: string) => {
      const el = this.find(id);
      if (el?.type !== "file" && el?.type !== "image") return;
      const abs = this.store.absPath(el.path);
      if (!abs || !inTauri()) return this.notify("Show in Finder works in the app only.");
      revealPath(abs).catch((e) => this.notify(`Could not show the file: ${errText(e)}`));
   };

   // Notes and html elements

   /** The note or html element selected alone (the menu's background, source and reload entries). */
   selectedEmbed(): Extract<CanvasElement, { type: "note" | "html" }> | null {
      const ids = this.selected();
      const el = ids.length === 1 ? this.find(ids[0]!) : undefined;
      return el && (el.type === "note" || el.type === "html") ? el : null;
   }

   /** Draws a note or html element on a card, or with no background of its own (`none`). */
   setFrame(id: string, frame: "card" | "none") {
      const el = this.find(id);
      if (el?.type !== "note" && el?.type !== "html") return;
      if ((el.frame ?? "card") === frame) return;
      this.apply([{ op: "update", id, patch: { frame } }]);
   }

   /** Opens a note's or html element's file in the editor. */
   openSource = (id: string) => {
      const el = this.find(id);
      if (el?.type !== "note" && el?.type !== "html") return;
      this.store.api
         .openPanelSource(el.path)
         .catch((e) => this.notify(`Could not open ${el.path}: ${errText(e)}`));
   };

   /** Puts a note's Markdown on the clipboard (the text as the board shows it, unsaved edits too). */
   copyNoteMarkdown = (id: string) => {
      const el = this.find(id);
      if (el?.type !== "note") return;
      const f = this.store.notes.get(el.path);
      if (f.status !== "ready") return this.notify("The note is not loaded.");
      this.copyText(f.content);
   };

   /** Puts a note's or html element's absolute file path on the clipboard. */
   copySourcePath = (id: string) => {
      const el = this.find(id);
      if (el?.type !== "note" && el?.type !== "html") return;
      const abs = this.store.notes.get(el.path).abs;
      if (!abs) return this.notify("The file path is not known yet.");
      this.copyText(abs);
   };

   private copyText(text: string) {
      if (!navigator.clipboard) return this.notify("The clipboard is not available.");
      navigator.clipboard
         .writeText(text)
         .catch((e) => this.notify(`Could not copy: ${errText(e)}`));
   }

   /** Loads an html element's frame again (its scripts start over). */
   reloadFrame = (id: string) => {
      const reloads = this.ui.get().reloads;
      this.ui.set({ reloads: { ...reloads, [id]: (reloads[id] ?? 0) + 1 } });
      this.store.clearFrameErrors(id);
   };

   /** An html element with `fit: "height"` takes its content's height (not an undo step). */
   fitHeight(id: string, h: number) {
      const el = this.find(id);
      if (el?.type !== "html" || el.fit !== "height") return;
      const next = Math.min(FIT_MAX, Math.max(24, Math.round(h)));
      if (Math.abs(el.h - next) < 1) return;
      this.apply([{ op: "update", id, patch: { h: next } }], { undoable: false });
   }

   // Frames (GLOSSARY "Frame")

   /** The frame selected alone (the menu's frame entries). */
   selectedFrame(): Extract<CanvasElement, { type: "frame" }> | null {
      const ids = this.selected();
      const el = ids.length === 1 ? this.find(ids[0]!) : undefined;
      return el?.type === "frame" ? el : null;
   }

   /** Whether the selection has elements a new frame can wrap (frames too; pins alone: no). */
   canWrap = () => this.selected().some((id) => framable(this.find(id) ?? { type: "pin" }));

   /** Wraps the selection in a new frame around it (one undo step) and selects the frame. */
   wrapSelection = () => {
      if (!this.canWrap()) return;
      const r = wrapOps(this.doc(), this.selected());
      if (!r) return;
      this.stopEditing();
      if (this.apply(r.ops)) this.select([r.frame.id]);
   };

   /**
    * Turns frame `id` into a subcanvas (collapses it to its card). Its members leave the selection
    * while hidden.
    */
   collapseFrame = (id: string) => {
      const f = this.find(id);
      if (f?.type !== "frame" || !canCollapse(this.doc(), id)) return;
      this.stopEditing();
      this.apply(collapseOps(this.doc(), id));
      const members = new Set(descendants(this.doc(), id));
      this.select(this.ui.get().selection.filter((s) => !members.has(s)));
   };

   /**
    * Turns subcanvas `id` back into a frame around its members (`expandOps`, one undo step), closes
    * it if it is open, and selects the frame.
    */
   expandFrame = (id: string) => {
      const f = this.find(id);
      if (f?.type !== "frame" || !f.collapsed) return;
      this.stopEditing();
      if (this.ui.get().openFrame === id) this.ui.set({ openFrame: null });
      if (this.apply(expandOps(this.doc(), id))) this.select([id]);
   };

   /**
    * Opens subcanvas `id` over the board (`FrameOverlay`). Its camera shows elements `focus` when it
    * opens (already open: they are revealed).
    */
   openFrame = (id: string, focus?: readonly string[]) => {
      const f = this.find(id);
      if (f?.type !== "frame" || !f.collapsed) return;
      if (this.ui.get().openFrame === id) {
         if (focus?.length) this.reveal(focus);
         return;
      }
      this.stopEditing();
      this.openFocus = focus?.length ? { frame: id, ids: [...focus] } : null;
      this.ui.set({ openFrame: id, selection: [], drill: null });
   };

   /** Closes the frame overlay. Its members leave the selection: they are not on the board. */
   closeFrame = () => {
      const id = this.ui.get().openFrame;
      if (!id) return;
      this.stopEditing();
      const members = new Set(descendants(this.doc(), id));
      // A new side chat started inside goes with it (`UiStore.set`).
      this.ui.set({
         openFrame: null,
         selection: this.ui.get().selection.filter((s) => !members.has(s)),
      });
   };

   /**
    * Deletes frame `id` and keeps its members selected, in its parent frame or in none (one undo
    * step).
    */
   removeFrame = (id: string) => {
      if (this.find(id)?.type !== "frame") return;
      const members = frameMembers(this.doc(), id).map((e) => e.id);
      this.stopEditing();
      if (this.ui.get().openFrame === id) this.ui.set({ openFrame: null });
      // A subcanvas first turns back into a frame: its members land where its card is, not at their
      // places in its infinite space.
      const ops: Op[] = [...expandOps(this.doc(), id), { op: "delete", ids: [id] }];
      if (this.apply(ops)) this.select(members);
   };

   /** Fits open frame `id` around its descendants with some room (they stay where they are). */
   fitFrame = (id: string) => {
      const f = this.find(id);
      if (f?.type !== "frame" || f.collapsed) return;
      const box = boundsOf(descendantEls(this.doc(), id));
      if (!box) return;
      const patch = {
         x: Math.round(box.x - FRAME_PAD),
         y: Math.round(box.y - FRAME_PAD),
         w: Math.round(box.w + FRAME_PAD * 2),
         h: Math.round(box.h + FRAME_PAD * 2),
      };
      const resized = applyOps(this.doc(), [{ op: "update", id, patch }]).doc;
      this.apply([{ op: "update", id, patch }, ...captureOps(resized, id)]);
   };

   /** After a drag: the dragged elements join or leave frames by where they are (same undo step). */
   refit(ids: readonly string[], undoKey?: string) {
      const ops = refitOps(this.doc(), this.expand(ids), this.ui.get().openFrame);
      if (ops.length) this.apply(ops, { undoKey });
   }

   /** After frame `id` was resized: it takes what lies wholly inside it, and lets go of the rest. */
   capture(id: string, undoKey?: string) {
      const ops = captureOps(this.doc(), id);
      if (ops.length) this.apply(ops, { undoKey });
   }

   /** What to show when subcanvas `frame` opens (`openFrame`'s `focus`), once; empty: nothing. */
   takeOpenFocus(frame: string): string[] {
      const f = this.openFocus;
      if (f?.frame !== frame) return [];
      this.openFocus = null;
      return f.ids;
   }

   /** Registers a camera (the View: the board's, an open subcanvas's); returns the unregister. */
   pushCamera(target: CameraTarget): () => void {
      this.cameras.push(target);
      return () => {
         const i = this.cameras.lastIndexOf(target);
         if (i >= 0) this.cameras.splice(i, 1);
      };
   }

   /**
    * The camera on screen: the open subcanvas's, else the board's (null: none registered). A
    * subcanvas that just closed (or has not mounted yet) is skipped.
    */
   camera(): CameraTarget | null {
      const open = this.ui.get().openFrame;
      for (let i = this.cameras.length - 1; i >= 0; i--) {
         const c = this.cameras[i]!;
         if (c.frame === null || c.frame === open) return c;
      }
      return null;
   }

   /**
    * Brings elements `ids` on screen: the view pans to them when they are off screen. An element not
    * in the open subcanvas (at any depth) closes it first: it shows on the board.
    */
   reveal = (ids: readonly string[]) => {
      if (!ids.length) return;
      const open = this.ui.get().openFrame;
      if (open) {
         // Pins name their subcanvas in `frameId`; other elements may be in a frame in it.
         const folded = foldedMembers(this.doc());
         const inside = (id: string) =>
            folded.get(id) === open || frameIdOf(this.find(id) ?? { id }) === open;
         if (!ids.every(inside)) this.closeFrame();
      }
      this.camera()?.reveal(ids);
   };

   /** Shows a short message over the board for a few seconds. */
   notify(text: string) {
      this.ui.set({ notice: text });
      clearTimeout(this.noticeTimer);
      this.noticeTimer = setTimeout(() => this.ui.set({ notice: null }), NOTICE_MS);
   }

   /** The text last copied in this board, for a paste when the system clipboard gives nothing. */
   lastCopied = () => this.clip;

   duplicate = () => {
      const text = toClipboard(this.doc(), this.selectedWithMembers());
      if (!text) return;
      const pasted = fromClipboard(text, PASTE_STEP);
      if (!pasted?.length) return;
      const { els, existing } = oneCardPerTask(this.doc(), pasted);
      void this.placeCopies(els, existing);
   };

   /** Task cards in the selection whose size is not the default size. */
   private resizedTaskCards() {
      const [w, h] = TASK_CARD_SIZE;
      return this.selected()
         .map((id) => this.find(id))
         .filter((e) => e?.type === "task" && (e.w !== w || e.h !== h));
   }

   /** True when the selection has a task card that is not the default size. */
   canResetSize = () => this.resizedTaskCards().length > 0;

   /** Sets the selected task cards to the default size, top left kept: one undo step. */
   resetSize = () => {
      const [w, h] = TASK_CARD_SIZE;
      const ops: Op[] = this.resizedTaskCards().map((e) => ({
         op: "update",
         id: e!.id,
         patch: { w, h },
      }));
      if (ops.length) this.apply(ops);
   };

   /** True when the selection has a task card. */
   canHideTaskCards = () => this.selected().some((id) => this.find(id)?.type === "task");

   /** Removes the selected task cards only (never the tasks): one undo step. Other elements stay. */
   hideTaskCards = () => {
      const ids = this.selected().filter((id) => this.find(id)?.type === "task");
      if (ids.length) this.apply([{ op: "delete", ids }]);
   };

   // Undo

   undo = () => {
      this.stopEditing();
      this.store.undo();
      this.dropGone();
   };

   redo = () => {
      this.stopEditing();
      this.store.redo();
      this.dropGone();
   };

   /** Removes ids that are no longer in the document, or now hidden in a frame, from the selection. */
   dropGone() {
      const ids = this.selected();
      if (ids.length !== this.ui.get().selection.length) this.select(ids);
      // The previewed link was deleted, or shows no issue or PR any more: its preview closes.
      const preview = this.ui.get().issuePreview;
      if (!preview) return;
      const el = this.find(preview);
      if (el?.type !== "link" || !this.store.liveLink(el.url)) this.closeIssuePreview();
   }

   // Arrange

   private arrangeOpts = (): ArrangeOpts => ({
      drill: this.ui.get().drill,
      sizes: this.sizes,
      fold: { open: this.ui.get().openFrame },
   });

   /** Whether the selection can be aligned (2+ units, or one in a frame) or distributed (3+). */
   canArrange = (how: "align" | "distribute") =>
      canArrange(this.doc(), this.selected(), how, this.arrangeOpts());

   /** Aligns or distributes the selection; moved elements join the frame they land in. One undo step. */
   arrange = (how: Arrange) => {
      const doc = this.doc();
      const moves = arrangeOps(doc, this.selected(), how, this.arrangeOpts());
      if (!moves.length) return;
      const after = applyOps(doc, moves).doc;
      const refit = refitOps(after, this.expand(movedIds(moves)), this.ui.get().openFrame);
      this.apply([...moves, ...refit]);
   };

   // Style

   /** Applies a style to the selection (to the elements that have it) and keeps it as the default. */
   applyStyle = (patch: StylePatch) => {
      const { bend, route, ...defaults } = patch;
      this.ui.set({ style: { ...this.ui.get().style, ...defaults } });
      const ops: Op[] = [];
      for (const id of this.selected()) {
         const el = this.find(id);
         if (!el) continue;
         const p = elementStylePatch(el, patch);
         if (Object.keys(p).length) ops.push({ op: "update", id, patch: p });
      }
      this.apply(ops);
   };

   // Measured sizes

   /** Notes a size React Flow measured; written to the document a moment later, not as an undo step. */
   measured(id: string, w: number, h: number) {
      const prev = this.sizes.get(id);
      if (prev && Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - h) < 0.5) return false;
      this.sizes.set(id, { w, h });
      clearTimeout(this.measureTimer);
      this.measureTimer = setTimeout(() => this.writeMeasured(), MEASURE_MS);
      return true;
   }

   /** Writes measured sizes (`measured`) and arrow bounds that changed. */
   writeMeasured() {
      if (this.store.getSnapshot().status !== "ready") return;
      const doc = this.doc();
      const ops = measuredOps(doc, this.sizes);
      if (ops.length) this.apply(ops, { undoable: false });
   }

   /** Outlines elements in violet for a few seconds (added to those outlined now). */
   flash(ids: readonly string[]) {
      if (!ids.length) return;
      this.ui.set({ flash: [...new Set([...this.ui.get().flash, ...ids])] });
      clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => this.ui.set({ flash: [] }), FLASH_MS);
   }

   dispose() {
      clearTimeout(this.measureTimer);
      clearTimeout(this.flashTimer);
      clearTimeout(this.noticeTimer);
   }
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
/** A canvas coordinate to two decimals. */
export const round = (v: number) => Math.round(v * 100) / 100;

/** The updates that bring `measured` and arrow bounds in line with what the View drew. */
export function measuredOps(doc: CanvasDoc, sizes: Sizes): Op[] {
   const ops: Op[] = [];
   for (const el of doc.elements) {
      if (isArrow(el)) {
         const b = arrowBounds(arrowGeo(doc, el, STROKE[styleOf(el).strokeWidth], sizes));
         if (!near(b.x, el.x) || !near(b.y, el.y) || !near(b.w, el.w) || !near(b.h, el.h))
            ops.push({ op: "update", id: el.id, patch: b });
         continue;
      }
      // Only a text sizes itself. Any other element is `w`×`h`: a `measured` that says otherwise
      // (left by an earlier build) is brought back in line.
      const m = el.type === "text" ? sizes.get(el.id) : el.measured && { w: el.w, h: el.h };
      if (!m) continue;
      const cur = el.measured ?? { w: el.w, h: el.h };
      if (!near(cur.w, m.w) || !near(cur.h, m.h))
         ops.push({
            op: "update",
            id: el.id,
            patch: { measured: { w: round(m.w), h: round(m.h) } },
         });
   }
   return ops;
}

/** The fields of `patch` that apply to `el`. */
function elementStylePatch(el: CanvasElement, patch: StylePatch): Record<string, unknown> {
   const out: Record<string, unknown> = {};
   const style: Record<string, unknown> = { ...el.style };
   let styleChanged = false;
   const setStyle = (k: string, v: unknown) => {
      if (v === undefined || style[k] === v) return;
      style[k] = v;
      styleChanged = true;
   };
   switch (el.type) {
      case "brace":
      case "icon":
         setStyle("color", patch.color);
         setStyle("strokeWidth", patch.strokeWidth);
         setStyle("size", patch.size);
         break;
      case "frame":
         setStyle("color", patch.color);
         setStyle("fill", patch.fill);
         break;
      case "rect":
      case "ellipse":
         setStyle("color", patch.color);
         setStyle("fill", patch.fill);
         setStyle("strokeWidth", patch.strokeWidth);
         setStyle("size", patch.size);
         break;
      case "text":
         setStyle("color", patch.color);
         if (patch.size && FONT[patch.size] !== el.fontSize) out.fontSize = FONT[patch.size];
         if (patch.weight && patch.weight !== el.weight) out.weight = patch.weight;
         if (patch.align && patch.align !== el.align) out.align = patch.align;
         break;
      case "arrow":
         setStyle("color", patch.color);
         setStyle("strokeWidth", patch.strokeWidth);
         if (patch.heads && patch.heads !== el.heads) out.heads = patch.heads;
         if (patch.bend !== undefined && patch.bend !== el.bend) out.bend = patch.bend;
         if (patch.route && patch.route !== (el.route ?? "line")) out.route = patch.route;
         break;
   }
   if (styleChanged) out.style = style;
   return out;
}

export const BoardContext = createContext<Board | null>(null);

export function useBoard(): Board {
   const b = useContext(BoardContext);
   if (!b) throw new Error("useBoard outside a board");
   return b;
}

/** The board's document, for React. */
export function useDoc(board: Board): CanvasDoc {
   return useSyncExternalStore(board.store.subscribe, board.doc);
}

/**
 * After a drag of our own (a creation gesture, an arrow handle) the browser fires a click on the
 * pane, which would clear the selection: the next click is dropped.
 */
export function swallowNextClick() {
   const eat = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
   };
   window.addEventListener("click", eat, { capture: true, once: true });
   setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
}
