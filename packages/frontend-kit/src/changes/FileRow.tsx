import type { LineCommentState, SessionApi } from "@harness/api";
import {
   cn,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuSub,
   DropdownMenuSubContent,
   DropdownMenuSubTrigger,
   DropdownMenuTrigger,
   Tooltip,
} from "@harness/ui";
import { ChevronRight, Circle, CircleCheck, Copy, MoreHorizontal } from "lucide-react";
import { activeCommentsOn } from "../review";
import { CommentCount, DiffViewer, LineCounts } from "./DiffViewer";
import type { FilePatch } from "./diff";

const copy = (text: string) => void navigator.clipboard.writeText(text).catch(() => {});

/** Per-file actions. Copy is a submenu so more top-level entries fit later. */
export function FileMenu({ path, root }: { path: string; root: string | null | undefined }) {
   const name = path.slice(path.lastIndexOf("/") + 1);
   return (
      <DropdownMenu>
         <DropdownMenuTrigger
            aria-label={`Actions for ${path}`}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground data-[state=open]:bg-accent"
            onClick={(e) => e.stopPropagation()}
         >
            <MoreHorizontal className="size-4" />
         </DropdownMenuTrigger>
         <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuSub>
               <DropdownMenuSubTrigger>
                  <Copy /> Copy
               </DropdownMenuSubTrigger>
               <DropdownMenuSubContent>
                  {root && (
                     <DropdownMenuItem onSelect={() => copy(`${root.replace(/\/$/, "")}/${path}`)}>
                        Absolute path
                     </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => copy(path)}>Relative path</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => copy(name)}>Filename</DropdownMenuItem>
               </DropdownMenuSubContent>
            </DropdownMenuSub>
         </DropdownMenuContent>
      </DropdownMenu>
   );
}

/** One collapsible file: name, folder, +/−, viewed and actions; the condensed unified diff when open. */
export function FileRow({
   api,
   file,
   comments = [],
   rowClassName = "bg-background hover:bg-[color-mix(in_oklab,var(--accent)_50%,var(--background))]",
   root,
   open,
   onToggle,
   viewed,
   onViewed,
}: {
   /** Absent: line comments are off (no comment widgets). */
   api?: SessionApi;
   file: FilePatch;
   comments?: readonly LineCommentState[];
   /** Background and hover classes of the sticky row (opaque, so the diff scrolls under it). */
   rowClassName?: string;
   root: string | null | undefined;
   open: boolean;
   onToggle: () => void;
   viewed: boolean;
   onViewed: (on: boolean) => void;
}) {
   const slash = file.path.lastIndexOf("/");
   return (
      <div>
         {/* Sticky while its diff scrolls by, so the file in view stays named. Opaque bg under the hover tint.
             Opening changes nothing that moves the row (ADR 0046): it is always sticky (a closed row has no room to
             stick, and the same layer keeps pixel snapping the same), and the line under it is an inset shadow, not a
             border that would take 1px from the height. */}
         <div
            className={cn(
               "group sticky top-0 z-10 flex h-8 items-center gap-1.5 pr-2 pl-2 text-sm",
               rowClassName,
               open && "shadow-[inset_0_-1px_0_var(--border)]",
            )}
         >
            <button
               className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left"
               aria-expanded={open}
               onClick={onToggle}
            >
               <ChevronRight
                  className={cn(
                     "size-3.5 shrink-0 text-muted-foreground transition-transform",
                     open && "rotate-90",
                  )}
               />
               {/* Baseline: the mono counts and the small folder name line up with the file name's text. */}
               <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                  <span className={cn("shrink-0 truncate", viewed && "text-muted-foreground")}>
                     {file.path.slice(slash + 1)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                     {slash > 0 ? file.path.slice(0, slash) : ""}
                  </span>
                  <CommentCount n={activeCommentsOn(comments, file.path)} />
                  <LineCounts
                     additions={file.additions}
                     deletions={file.deletions}
                     className={cn(viewed && "opacity-50")}
                  />
               </span>
            </button>
            <Tooltip content={viewed ? "Mark as not viewed" : "Mark as viewed"}>
               <button
                  aria-label={
                     viewed ? `Mark ${file.path} as not viewed` : `Mark ${file.path} as viewed`
                  }
                  aria-pressed={viewed}
                  className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  onClick={() => onViewed(!viewed)}
               >
                  {viewed ? (
                     <CircleCheck className="size-4 text-emerald-500" />
                  ) : (
                     <Circle className="size-4" />
                  )}
               </button>
            </Tooltip>
            <FileMenu path={file.path} root={root} />
         </div>
         {open && (
            <div className="mb-2 border-b">
               <DiffViewer api={api} file={file} comments={comments} mode="unified" wrap />
            </div>
         )}
      </div>
   );
}
