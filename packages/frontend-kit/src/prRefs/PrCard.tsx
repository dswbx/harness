// A PR as a card body and as a bare chip: for a Frontend that draws its own frame (a canvas link).
import { type PrEntry, type PrInfo, repoName, shortUrl } from "@harness/api";
import { cn } from "@harness/ui";
import { CircleDashed } from "lucide-react";
import { plural } from "../lib/plural";
import { formatRelativeTime, useNow } from "../lib/time";
import { prStateVisual } from "./prState";

const Dot = () => <span aria-hidden>·</span>;

/** Checks as a short text: "Draft", "Merged", "Closed" for a PR that is not open, else "✓ 4/4", "✗ 3/4" or, while
 * checks run or required checks have not reported yet, "○ 0/5" (null without checks). */
export function prChecksText(pr: PrInfo): string | null {
   if (pr.state !== "open") return prStateVisual(pr.state).label;
   if (pr.checks_total === 0) return null;
   const mark = pr.checks === "failing" ? "✗" : pr.checks === "pending" ? "○" : "✓";
   return `${mark} ${pr.checks_passed}/${pr.checks_total}`;
}

/**
 * A PR in four rows: state icon · #N · repo · age / the title (2 lines) / author · checks · Conflicts · +add −del ·
 * files / the short URL. A closed PR's title is dimmed. `headerClassName`: e.g. room for a button over the corner.
 */
export function PrCardBody({
   pr,
   headerClassName,
   className,
}: {
   pr: PrInfo;
   headerClassName?: string;
   className?: string;
}) {
   const now = useNow();
   const v = prStateVisual(pr.state, pr.checks);
   const checks = prChecksText(pr);
   const conflicts =
      (pr.state === "open" || pr.state === "draft") && pr.mergeable === "conflicting";
   return (
      <div
         className={cn("flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground", className)}
         data-pr-card
      >
         <div
            className={cn("flex min-w-0 shrink-0 items-center gap-1.5 leading-4", headerClassName)}
         >
            <v.Icon
               strokeWidth={2.2}
               className={cn("size-3.5 shrink-0", v.fg)}
               aria-label={v.label}
            />
            <span className="shrink-0 font-mono font-medium text-foreground/90 select-text">
               #{pr.number}
            </span>
            <Dot />
            <span className="min-w-0 truncate">{repoName(pr.repo)}</span>
            <Dot />
            <span className="shrink-0">{formatRelativeTime(Date.parse(pr.updated_at), now)}</span>
         </div>
         <div
            className={cn(
               "line-clamp-2 shrink-0 text-ui-sm leading-snug font-semibold select-text",
               pr.state === "closed" ? "text-muted-foreground" : "text-foreground",
            )}
         >
            {pr.title}
         </div>
         <div className="flex min-w-0 shrink-0 items-center gap-x-1.5 overflow-hidden whitespace-nowrap">
            {/* The author keeps its name (up to 8rem); the file count is cut first. */}
            <span className="max-w-32 shrink-0 truncate">{pr.author}</span>
            {checks && (
               <>
                  <Dot />
                  <span
                     className={cn(
                        "shrink-0",
                        pr.state === "open" &&
                           pr.checks === "failing" &&
                           "text-red-600 dark:text-red-400",
                        pr.state === "open" &&
                           pr.checks === "pending" &&
                           "text-amber-600 dark:text-amber-400",
                        pr.state === "merged" && v.fg,
                     )}
                  >
                     {checks}
                  </span>
               </>
            )}
            {conflicts && (
               <>
                  <Dot />
                  <span className="shrink-0 text-red-600 dark:text-red-400" data-pr-conflicts>
                     Conflicts
                  </span>
               </>
            )}
            <Dot />
            <span className="shrink-0 font-mono">
               <span className="text-emerald-600 dark:text-emerald-400">+{pr.additions}</span>{" "}
               <span className="text-red-600 dark:text-red-400">−{pr.deletions}</span>
            </span>
            <Dot />
            <span className="min-w-0 truncate">{plural(pr.changed_files, "file")}</span>
         </div>
         <div className="mt-auto shrink-0 truncate font-mono text-[11px] text-muted-foreground/80 select-text">
            {shortUrl(pr.url)}
         </div>
      </div>
   );
}

/**
 * A PR chip with no link, popover or hover look (a canvas link that draws its own frame and opens the link itself):
 * state icon, `text` (`owner/repo#N`) and the title. Missing or not loaded: `text` only, muted.
 */
export function PrChipBare({
   entry,
   text,
   className,
}: {
   entry: PrEntry;
   text: string;
   className?: string;
}) {
   const pr = entry.status === "found" ? entry.pr : null;
   const v = pr ? prStateVisual(pr.state, pr.checks) : null;
   const Icon = v?.Icon ?? CircleDashed;
   return (
      <span
         className={cn(
            "inline-block cursor-default truncate align-bottom",
            !pr && "text-muted-foreground",
            className,
         )}
         data-pr-chip
         role="img"
         aria-label={pr ? `${text} ${pr.title}, ${v!.label}` : text}
      >
         <Icon
            strokeWidth={2.2}
            className={cn(
               "mr-[3px] inline size-[13px] align-[-2px]",
               v?.fg ?? "text-muted-foreground",
            )}
            aria-hidden
         />
         <span className="font-mono text-[0.9em]">{text}</span>
         {pr && <span className="ml-1 text-foreground/80">{pr.title}</span>}
      </span>
   );
}
