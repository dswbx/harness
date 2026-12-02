import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "@harness/ui";
import { Fragment } from "react";
import type { Board } from "../board/board";
import { useUi } from "../board/uiState";
import { ELEMENT_MENU } from "./menu";

/** The menu for the selected elements (the board selects what was right-clicked first). */
export function ElementMenu({ board }: { board: Board }) {
   // Entries depend on the selection.
   useUi(board.ui, (s) => s.selection);
   const entries = ELEMENT_MENU.filter((e) => e.when?.(board) ?? true);
   const groups = [...new Set(entries.map((e) => e.group))];
   return (
      <ContextMenuContent
         className="min-w-48"
         // "Side chat here" opened a composer that took the focus: the menu must not take it back.
         onCloseAutoFocus={(e) => {
            if (board.ui.get().side) e.preventDefault();
         }}
      >
         {groups.map((g, i) => (
            <Fragment key={g}>
               {i > 0 && <ContextMenuSeparator />}
               {entries
                  .filter((e) => e.group === g)
                  .map((e) => (
                     <ContextMenuItem
                        key={e.id}
                        onSelect={() => e.run(board)}
                        className={
                           e.destructive ? "text-destructive focus:text-destructive" : undefined
                        }
                     >
                        <e.icon />
                        {e.label}
                        {e.shortcut && (
                           <span className="ml-auto pl-4 text-xs text-muted-foreground">
                              {e.shortcut}
                           </span>
                        )}
                     </ContextMenuItem>
                  ))}
            </Fragment>
         ))}
      </ContextMenuContent>
   );
}
