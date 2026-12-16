import {
   ContextMenuContent,
   ContextMenuItem,
   ContextMenuSeparator,
   ContextMenuSub,
   ContextMenuSubContent,
   ContextMenuSubTrigger,
} from "@harness/ui";
import { Fragment, memo, type MouseEvent as ReactMouseEvent } from "react";
import { type Board, useDoc } from "../board/board";
import { ownerOf } from "../board/flow";
import { useUi } from "../board/uiState";
import { ELEMENT_MENU, type MenuEntry } from "./menu";

/** The menu for the selected elements (the board selects what was right-clicked first). */
export const ElementMenu = memo(function ElementMenu({ board }: { board: Board }) {
   return (
      <ContextMenuContent
         className="min-w-48"
         // "Side chat here" opened a composer, "Edit text" a text field, "Edit link…" a popover,
         // "Export…" a dialog: each took the focus, and the menu must not take it back.
         onCloseAutoFocus={(e) => {
            const s = board.ui.get();
            if (!(s.side || s.editing || s.linkUrlOpen || board.exporter?.isOpen())) return;
            e.preventDefault();
            // "Comment" mounted its field while the menu trapped the focus: give it the focus now.
            if (s.side?.kind !== "commentDraft" && s.side?.kind !== "comment") return;
            document.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
         }}
      >
         <Entries board={board} />
      </ContextMenuContent>
   );
});

/** The menu's entries; mounted only while the menu is open, so a closed menu does no work. */
function Entries({ board }: { board: Board }) {
   // Entries depend on the selection and the document.
   useUi(board.ui, (s) => s.selection);
   useDoc(board);
   return <EntryList board={board} entries={ELEMENT_MENU} />;
}

/** `entries` shown for the selection, grouped, a line between groups; a submenu for children. */
function EntryList({ board, entries }: { board: Board; entries: readonly MenuEntry[] }) {
   const shown = entries.filter((e) => e.when?.(board) ?? true);
   const groups = [...new Set(shown.map((e) => e.group))];
   return groups.map((g, i) => (
      <Fragment key={g}>
         {i > 0 && <ContextMenuSeparator />}
         {shown
            .filter((e) => e.group === g)
            .map((e) =>
               e.children ? (
                  <ContextMenuSub key={e.id}>
                     <ContextMenuSubTrigger>
                        <e.icon />
                        {e.labelOf?.(board) ?? e.label}
                     </ContextMenuSubTrigger>
                     <ContextMenuSubContent className="min-w-48">
                        <EntryList board={board} entries={e.children} />
                     </ContextMenuSubContent>
                  </ContextMenuSub>
               ) : (
                  <ContextMenuItem
                     key={e.id}
                     onSelect={() => e.run(board)}
                     className={
                        e.destructive ? "text-destructive focus:text-destructive" : undefined
                     }
                  >
                     <e.icon />
                     {e.labelOf?.(board) ?? e.label}
                     {e.shortcut && (
                        <span className="ml-auto pl-4 text-xs text-muted-foreground">
                           {e.shortcut}
                        </span>
                     )}
                  </ContextMenuItem>
               ),
            )}
      </Fragment>
   ));
}

/** The board's `contextmenu` handler: right-click on an element selects it (unless it is in the selection). */
export function onBoardContextMenu(board: Board, e: ReactMouseEvent) {
   const t = e.target as Element;
   // After a marquee, React Flow covers the selection with its own rect: the menu is for the selection.
   if (t.closest?.(".react-flow__nodesselection")) {
      if (board.ui.get().selection.length === 0 || board.ui.get().editing) e.preventDefault();
      return;
   }
   const hit = t.closest?.(".react-flow__node, .react-flow__edge, [data-element]");
   const raw = hit?.getAttribute("data-id") ?? hit?.getAttribute("data-element");
   const id = raw ? ownerOf(raw) : null;
   if (!id || !board.find(id) || board.ui.get().editing) {
      // No menu on empty canvas or while editing.
      e.preventDefault();
      return;
   }
   if (!board.ui.get().selection.includes(id)) board.select([id]);
}
