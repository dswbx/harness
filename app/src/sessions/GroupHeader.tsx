import type { FrontendManifest } from "@harness/api";
import {
   cn,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuLabel,
   DropdownMenuTrigger,
} from "@harness/ui";
import { ChevronRight, Folder, Plus, Zap } from "lucide-react";
import { frontendIcon } from "../composer/FrontendField";
import { type Group, groupSize } from "./sessionGroups";

/**
 * A group's header: its folded caret and count, with the + that starts a Session in it. The Quick
 * group's + opens a menu of Frontends when more than one is installed. A folder
 * group's header is also its drag handle (`onDragStart`, see `useFolderDrag`).
 */
export function GroupHeader({
   g,
   open,
   onToggle,
   onNewInFolder,
   onNewQuick,
   frontends = [],
   onDragStart,
}: {
   g: Group;
   open: boolean;
   onToggle: () => void;
   /** Starts dragging this folder group to reorder it. */
   onDragStart?: (e: React.PointerEvent) => void;
   /** Opens the Composer with this folder picked (the + on a folder group). */
   onNewInFolder?: (folder: string) => void;
   /** Starts a Quick Session right away (the + on the Quick group), with the Frontend picked in its menu. */
   onNewQuick?: (frontendId?: string) => void;
   /** The Frontends the Quick group's + offers; with one or none, the + starts the default at once. */
   frontends?: FrontendManifest[];
}) {
   // A folder whose Sessions are all hidden still starts new ones there.
   const first = g.sessions[0] ?? g.hidden?.[0];
   const newQuick = (frontendId?: string) => {
      if (!open) onToggle();
      onNewQuick?.(frontendId);
   };
   const plusClass =
      "absolute right-1 grid size-5 place-items-center rounded text-muted-foreground transition hover:bg-accent hover:text-accent-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground";
   return (
      <div
         className="group/hdr relative flex items-center"
         data-folder-group={g.folder && onDragStart ? g.id : undefined}
      >
         <button
            aria-expanded={open}
            onClick={() => onToggle()}
            onPointerDown={onDragStart}
            className={cn(
               "flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-xs font-medium text-muted-foreground transition-[padding] hover:text-foreground group-hover/hdr:pr-7 group-has-focus-visible/hdr:pr-7",
               g.quick && "pr-7",
            )}
         >
            {g.folder && <Folder className="size-3.25 shrink-0" />}
            {g.quick && <Zap className="size-3.25 shrink-0" />}
            <span className="min-w-0 truncate text-foreground/75 group-hover/hdr:text-foreground">
               {g.label}
            </span>
            <span className="shrink-0 tabular-nums">{groupSize(g)}</span>
            <ChevronRight
               className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")}
            />
         </button>
         {g.folder && onNewInFolder && first && (
            <button
               aria-label={`New Session in ${g.label}`}
               onClick={() => onNewInFolder(first.workspace.source_folder || first.folder)}
               className="absolute right-1 grid size-5 place-items-center rounded text-muted-foreground opacity-0 transition hover:bg-accent hover:text-accent-foreground group-hover/hdr:opacity-100 group-has-focus-visible/hdr:opacity-100 focus-visible:opacity-100"
            >
               <Plus className="size-3.5" />
            </button>
         )}
         {g.quick &&
            onNewQuick &&
            (frontends.length > 1 ? (
               <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                     <button aria-label="New Quick Session" className={plusClass}>
                        <Plus className="size-3.5" />
                     </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-44">
                     <DropdownMenuLabel>New Quick Session</DropdownMenuLabel>
                     {frontends.map((f) => {
                        const Icon = frontendIcon(f.id);
                        return (
                           <DropdownMenuItem key={f.id} onSelect={() => newQuick(f.id)}>
                              <Icon />
                              {f.name}
                           </DropdownMenuItem>
                        );
                     })}
                  </DropdownMenuContent>
               </DropdownMenu>
            ) : (
               <button
                  aria-label="New Quick Session"
                  onClick={() => newQuick()}
                  className={plusClass}
               >
                  <Plus className="size-3.5" />
               </button>
            ))}
      </div>
   );
}
