import {
   AlignStartVertical,
   ArrowDownToLine,
   ArrowUpToLine,
   ClipboardCopy,
   Code,
   Copy,
   ExternalLink,
   EyeOff,
   FileCode,
   FolderSearch,
   Frame,
   Group,
   ImageDown,
   Link2,
   Maximize2,
   MessageCirclePlus,
   MessageSquarePlus,
   Minimize2,
   PanelTop,
   Pencil,
   RefreshCw,
   RotateCcw,
   Scaling,
   Scan,
   Square,
   SquareArrowOutUpRight,
   SquareX,
   Trash,
   Type,
   Ungroup,
} from "lucide-react";
import type { Board } from "../board/board";
import { canCollapse } from "../doc/frames";
import { showsAsChip } from "../doc/link";
import { ALIGN_ACTIONS, type ArrangeAction, DISTRIBUTE_ACTIONS } from "./arrange";

/**
 * One entry of the element menu. Entries with the same `group` sit together, groups are split by a
 * line. Later steps add entries here (Ask Main Thread, Side chat here).
 */
export type MenuEntry = {
   id: string;
   group: string;
   label: string;
   /** The label for the selection, when it depends on it (default: `label`). */
   labelOf?: (board: Board) => string;
   icon: typeof Copy;
   shortcut?: string;
   destructive?: boolean;
   /** Shown only when this is true for the selection (default: always). */
   when?: (board: Board) => boolean;
   run: (board: Board) => void;
   /** A submenu: these entries (grouped like the menu's), shown on hover; `run` is not used. */
   children?: MenuEntry[];
};

const arrangeEntry = (group: string, a: ArrangeAction): MenuEntry => ({
   id: a.id,
   group,
   label: a.label,
   icon: a.icon,
   when: (b) => b.canArrange("align" in a.how ? "align" : "distribute"),
   run: (b) => b.arrange(a.how),
});

/** Runs `fn` with the link selected alone. */
const onLink = (fn: (b: Board, id: string) => void) => (b: Board) => {
   const el = b.selectedLink();
   if (el) fn(b, el.id);
};

/** Runs `fn` with the frame selected alone. */
const onFrame = (fn: (b: Board, id: string) => void) => (b: Board) => {
   const el = b.selectedFrame();
   if (el) fn(b, el.id);
};

/** Runs `fn` with the file or image selected alone. */
const onFile = (fn: (b: Board, id: string) => void) => (b: Board) => {
   const el = b.selectedFile();
   if (el) fn(b, el.id);
};

export const ELEMENT_MENU: MenuEntry[] = [
   {
      id: "side-chat",
      group: "chat",
      label: "Side chat here",
      icon: MessageCirclePlus,
      shortcut: "⌘ double-click",
      run: (b) => b.sideChatOnSelection(),
   },
   {
      id: "comment",
      group: "chat",
      label: "Comment",
      icon: MessageSquarePlus,
      run: (b) => b.commentOnSelection(),
   },
   {
      id: "open",
      group: "file",
      label: "Open",
      icon: ExternalLink,
      when: (b) => !!b.selectedFile(),
      run: onFile((b, id) => b.openFile(id)),
   },
   {
      id: "reveal",
      group: "file",
      label: "Show in Finder",
      icon: FolderSearch,
      when: (b) => !!b.selectedFile(),
      run: onFile((b, id) => b.revealFile(id)),
   },
   {
      id: "frame-none",
      group: "embed",
      label: "No background",
      icon: Square,
      when: (b) => {
         const el = b.selectedEmbed();
         return !!el && (el.frame ?? "card") === "card";
      },
      run: (b) => {
         const el = b.selectedEmbed();
         if (el) b.setFrame(el.id, "none");
      },
   },
   {
      id: "frame-card",
      group: "embed",
      label: "Card background",
      icon: PanelTop,
      when: (b) => b.selectedEmbed()?.frame === "none",
      run: (b) => {
         const el = b.selectedEmbed();
         if (el) b.setFrame(el.id, "card");
      },
   },
   {
      id: "open-source",
      group: "source",
      label: "Open in editor",
      icon: Code,
      when: (b) => !!b.selectedEmbed(),
      run: (b) => {
         const el = b.selectedEmbed();
         if (el) b.openSource(el.id);
      },
   },
   {
      id: "copy-markdown",
      group: "source",
      label: "Copy as Markdown",
      icon: ClipboardCopy,
      when: (b) => b.selectedEmbed()?.type === "note",
      run: (b) => {
         const el = b.selectedEmbed();
         if (el) b.copyNoteMarkdown(el.id);
      },
   },
   {
      id: "copy-path",
      group: "source",
      label: "Copy file path",
      icon: FileCode,
      when: (b) => !!b.selectedEmbed(),
      run: (b) => {
         const el = b.selectedEmbed();
         if (el) b.copySourcePath(el.id);
      },
   },
   {
      id: "reload-frame",
      group: "embed",
      label: "Reload",
      icon: RefreshCw,
      when: (b) => b.selectedEmbed()?.type === "html",
      run: (b) => {
         const el = b.selectedEmbed();
         if (el) b.reloadFrame(el.id);
      },
   },
   {
      id: "open-link",
      group: "link",
      label: "Open link",
      icon: ExternalLink,
      when: (b) => !!b.selectedLink(),
      run: onLink((b, id) => b.openLink(id)),
   },
   {
      id: "edit-link-text",
      group: "link",
      label: "Edit text",
      icon: Type,
      when: (b) => {
         const el = b.selectedLink();
         return !!el && showsAsChip(el);
      },
      run: onLink((b, id) => b.startEditing(id)),
   },
   {
      id: "edit-link",
      group: "link",
      label: "Edit link…",
      icon: Pencil,
      when: (b) => !!b.selectedLink(),
      run: (b) => b.ui.set({ linkUrlOpen: true }),
   },
   {
      id: "show-as-card",
      group: "link",
      label: "Show as card",
      icon: PanelTop,
      when: (b) => b.selectedLink()?.display === "link",
      run: onLink((b, id) => b.setLinkDisplay(id, "card")),
   },
   {
      id: "show-as-link",
      group: "link",
      label: "Show as link",
      icon: Link2,
      when: (b) => b.selectedLink()?.display === "card",
      run: onLink((b, id) => b.setLinkDisplay(id, "link")),
   },
   {
      id: "refresh-preview",
      group: "link",
      label: "Refresh preview",
      icon: RefreshCw,
      when: (b) => !!b.selectedLink(),
      run: onLink((b, id) => void b.fetchPreview(id, true)),
   },
   {
      id: "restart-shell",
      group: "terminal",
      label: "Restart shell",
      icon: RotateCcw,
      when: (b) => !!b.selectedTerminal(),
      run: (b) => {
         const el = b.selectedTerminal();
         if (el) void b.restartTerminal(el.id);
      },
   },
   {
      id: "open-frame",
      group: "frame",
      label: "Open subcanvas",
      icon: SquareArrowOutUpRight,
      shortcut: "double-click",
      when: (b) => !!b.selectedFrame()?.collapsed,
      run: onFrame((b, id) => b.openFrame(id)),
   },
   {
      id: "rename-frame",
      group: "frame",
      label: "Rename",
      icon: Pencil,
      shortcut: "Enter",
      when: (b) => !!b.selectedFrame(),
      run: onFrame((b, id) => b.startEditing(id)),
   },
   {
      id: "collapse-frame",
      group: "frame",
      label: "Turn into subcanvas",
      icon: Minimize2,
      // Not for a frame in a subcanvas or one that holds a subcanvas (ADR 0044).
      when: (b) => {
         const f = b.selectedFrame();
         return !!f && canCollapse(b.doc(), f.id);
      },
      run: onFrame((b, id) => b.collapseFrame(id)),
   },
   {
      id: "expand-frame",
      group: "frame",
      label: "Turn back into frame",
      icon: Maximize2,
      when: (b) => !!b.selectedFrame()?.collapsed,
      run: onFrame((b, id) => b.expandFrame(id)),
   },
   {
      id: "fit-frame",
      group: "frame",
      label: "Fit frame to content",
      icon: Scan,
      when: (b) => {
         const f = b.selectedFrame();
         return !!f && !f.collapsed;
      },
      run: onFrame((b, id) => b.fitFrame(id)),
   },
   {
      id: "remove-frame",
      group: "frame",
      label: "Remove frame (keep content)",
      icon: SquareX,
      when: (b) => !!b.selectedFrame(),
      run: onFrame((b, id) => b.removeFrame(id)),
   },
   {
      id: "align",
      group: "arrange",
      label: "Align",
      icon: AlignStartVertical,
      when: (b) => b.canArrange("align"),
      run: () => {},
      children: [
         ...ALIGN_ACTIONS.map((a) => arrangeEntry("align", a)),
         ...DISTRIBUTE_ACTIONS.map((a) => arrangeEntry("distribute", a)),
      ],
   },
   {
      id: "wrap-frame",
      group: "order",
      label: "Wrap in frame",
      icon: Frame,
      shortcut: "⌘⌥F",
      when: (b) => b.canWrap(),
      run: (b) => b.wrapSelection(),
   },
   {
      id: "reset-size",
      group: "order",
      label: "Reset size",
      icon: Scaling,
      when: (b) => b.canResetSize(),
      run: (b) => b.resetSize(),
   },
   {
      id: "hide-from-board",
      group: "order",
      label: "Hide from board",
      icon: EyeOff,
      when: (b) => b.canHideTaskCards(),
      run: (b) => b.hideTaskCards(),
   },
   {
      id: "group",
      group: "order",
      label: "Group",
      icon: Group,
      shortcut: "⌘G",
      when: (b) => b.canGroup(),
      run: (b) => b.groupSelection(),
   },
   {
      id: "ungroup",
      group: "order",
      label: "Ungroup",
      icon: Ungroup,
      shortcut: "⌘⇧G",
      when: (b) => b.canUngroup(),
      run: (b) => b.ungroupSelection(),
   },
   {
      id: "front",
      group: "order",
      label: "Bring to front",
      icon: ArrowUpToLine,
      shortcut: "]",
      run: (b) => b.reorder("front"),
   },
   {
      id: "back",
      group: "order",
      label: "Send to back",
      icon: ArrowDownToLine,
      shortcut: "[",
      run: (b) => b.reorder("back"),
   },
   {
      id: "export-image",
      group: "export",
      label: "Export…",
      icon: ImageDown,
      shortcut: "⌘⇧E",
      run: (b) => b.exporter?.open(),
   },
   {
      id: "copy-png",
      group: "export",
      label: "Copy as PNG",
      icon: ClipboardCopy,
      shortcut: "⌘⇧C",
      run: (b) => b.exporter?.copy(),
   },
   {
      id: "duplicate",
      group: "edit",
      label: "Duplicate",
      icon: Copy,
      shortcut: "⌘D",
      run: (b) => b.duplicate(),
   },
   {
      id: "delete",
      group: "edit",
      label: "Delete",
      labelOf: (b) => (b.selectedFrame() ? "Delete frame and content" : "Delete"),
      icon: Trash,
      shortcut: "⌫",
      destructive: true,
      run: (b) => b.deleteSelection(),
   },
];
