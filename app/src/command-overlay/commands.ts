import {
   Archive,
   ArrowLeft,
   ArrowRight,
   DatabaseZap,
   ListTodo,
   PanelLeft,
   Plus,
   Settings,
   Trash2,
} from "lucide-react";
import { shortcutLabel } from "../shell/shortcuts";
import type { OverlayCommand } from "./types";

/** What the Commands do; the Shell owns all of it. An absent one leaves its Command out. */
export type CommandDeps = {
   newSession: () => void;
   openSettings: () => void;
   /** The All tasks view (only when a Frontend has one). */
   openTasks?: () => void;
   toggleSidebar: () => void;
   back: () => void;
   forward: () => void;
   /** Archives the selected Session (only with one selected). */
   archiveSession?: () => void;
   /** Asks to delete the selected Session (only with one selected). */
   deleteSession?: () => void;
   /** Drops the Search Index and builds it again in the background (ADR 0037). */
   rebuildSearchIndex?: () => void;
};

/** The overlay's Commands, in the order the full list shows them. */
export function overlayCommands(d: CommandDeps): OverlayCommand[] {
   const all: (OverlayCommand | null)[] = [
      {
         id: "new-session",
         title: "New Session",
         icon: Plus,
         keywords: ["create", "start"],
         shortcut: shortcutLabel("newSession"),
         run: d.newSession,
      },
      {
         id: "settings",
         title: "Settings",
         icon: Settings,
         keywords: ["preferences"],
         shortcut: shortcutLabel("settings"),
         run: d.openSettings,
      },
      d.openTasks
         ? {
              id: "all-tasks",
              title: "All tasks",
              icon: ListTodo,
              keywords: ["todo"],
              run: d.openTasks,
           }
         : null,
      {
         id: "toggle-sidebar",
         title: "Toggle sidebar",
         icon: PanelLeft,
         keywords: ["hide", "show"],
         shortcut: shortcutLabel("toggleSidebar"),
         run: d.toggleSidebar,
      },
      {
         id: "back",
         title: "Back",
         icon: ArrowLeft,
         keywords: ["previous"],
         shortcut: shortcutLabel("back"),
         run: d.back,
      },
      {
         id: "forward",
         title: "Forward",
         icon: ArrowRight,
         keywords: ["next"],
         shortcut: shortcutLabel("forward"),
         run: d.forward,
      },
      d.archiveSession
         ? {
              id: "archive-session",
              title: "Archive session",
              icon: Archive,
              keywords: ["hide", "done"],
              shortcut: shortcutLabel("archiveSession"),
              run: d.archiveSession,
           }
         : null,
      d.deleteSession
         ? {
              id: "delete-session",
              title: "Delete session…",
              icon: Trash2,
              keywords: ["remove"],
              shortcut: shortcutLabel("deleteSession"),
              run: d.deleteSession,
           }
         : null,
      d.rebuildSearchIndex
         ? {
              id: "rebuild-search-index",
              title: "Rebuild search index",
              icon: DatabaseZap,
              keywords: ["reindex", "search"],
              run: d.rebuildSearchIndex,
           }
         : null,
   ];
   return all.filter((c) => c !== null);
}
