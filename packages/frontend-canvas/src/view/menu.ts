import { ArrowDownToLine, ArrowUpToLine, Copy, MessageCirclePlus, Trash } from "lucide-react";
import type { Board } from "./board";

/**
 * One entry of the element menu. Entries with the same `group` sit together, groups are split by a
 * line. Later steps add entries here (Ask Main Thread, Side chat here).
 */
export type MenuEntry = {
   id: string;
   group: string;
   label: string;
   icon: typeof Copy;
   shortcut?: string;
   destructive?: boolean;
   run: (board: Board) => void;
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
      icon: Trash,
      shortcut: "⌫",
      destructive: true,
      run: (b) => b.deleteSelection(),
   },
];
