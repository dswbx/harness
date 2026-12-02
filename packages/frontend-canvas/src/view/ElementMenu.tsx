import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "@harness/ui";
import { Fragment } from "react";
import type { Board } from "./board";
import { ELEMENT_MENU } from "./menu";

/** The menu for the selected elements (the board selects what was right-clicked first). */
export function ElementMenu({ board }: { board: Board }) {
   const groups = [...new Set(ELEMENT_MENU.map((e) => e.group))];
   return (
      <ContextMenuContent className="min-w-48">
         {groups.map((g, i) => (
            <Fragment key={g}>
               {i > 0 && <ContextMenuSeparator />}
               {ELEMENT_MENU.filter((e) => e.group === g).map((e) => (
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
