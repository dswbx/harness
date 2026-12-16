// The preview of one PR: header with actions, title, meta, branches, the description as Markdown and "More details"
// (checks, reviewers, linked issues, labels). The content only: the Frontend puts it in its popover.
import {
   openExternalUrl,
   type PrCheck,
   type PrDetails,
   type PrInfo,
   type PrRefKey,
   type RepoId,
   repoName,
   sameRepo,
   usePr,
   usePrDetails,
} from "@harness/api";
import {
   Collapsible,
   CollapsibleContent,
   CollapsibleTrigger,
   cn,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuSeparator,
   DropdownMenuTrigger,
   ScrollArea,
   Tooltip,
} from "@harness/ui";
import {
   Check,
   ChevronRight,
   Circle,
   Ellipsis,
   ExternalLink,
   GitBranch,
   Link,
   MessageCirclePlus,
   X,
} from "lucide-react";
import type { ReactNode } from "react";
import { plural } from "../lib/plural";
import { formatRelativeTime, useNow } from "../lib/time";
import { Markdown } from "../markdown/Markdown";
import type { PrRefs } from "./prRefs";
import { prStateVisual } from "./prState";

const prUrl = (key: PrRefKey) => `https://github.com/${repoName(key.repo)}/pull/${key.number}`;
const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {});
const Dot = () => <span aria-hidden>·</span>;

/**
 * The preview of PR `prKey`: the cached PR shows at once, its details (description, checks, ...) as a skeleton until
 * they load. Loading: the ref and a skeleton; missing or no access: the ref, "No access" and Open on GitHub (`url`).
 * `onSideChat` adds "Side chat here" to the ⋯ menu.
 */
export function PrPreview({
   refs,
   prKey,
   url,
   onSideChat,
}: {
   refs: PrRefs;
   prKey: PrRefKey;
   /** The link as written; Open on GitHub uses it when the PR is not known. */
   url: string;
   onSideChat?: () => void;
}) {
   const entry = usePr(refs.store, prKey);
   const ref = `${repoName(prKey.repo)}#${prKey.number}`;
   if (entry.status === "found")
      return <Found pr={entry.pr} refs={refs} prKey={prKey} onSideChat={onSideChat} />;
   if (entry.status === "loading")
      return (
         <div className="flex animate-pulse flex-col gap-2" data-pr-preview="loading">
            <div className="font-mono text-xs text-muted-foreground">{ref}</div>
            <div className="h-4 w-3/4 rounded bg-muted" />
            <div className="h-3 w-1/2 rounded bg-muted" />
            <div className="h-3 w-2/3 rounded bg-muted" />
         </div>
      );
   return (
      <div className="flex items-center gap-2 text-xs" data-pr-preview="no-access">
         <span className="min-w-0 truncate font-mono font-medium text-foreground/90 select-text">
            {ref}
         </span>
         <span className="shrink-0 flex-1 text-muted-foreground">No access</span>
         <OpenButton url={url} />
      </div>
   );
}

const ICON_BUTTON =
   "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground";

function OpenButton({ url }: { url: string }) {
   return (
      <Tooltip content="Open on GitHub">
         <button
            type="button"
            aria-label="Open on GitHub"
            className={ICON_BUTTON}
            onClick={() => openExternalUrl(url)}
         >
            <ExternalLink className="size-3.5" aria-hidden />
         </button>
      </Tooltip>
   );
}

const REVIEW = {
   approved: { label: "Approved", cls: "text-emerald-600 dark:text-emerald-400" },
   changes_requested: { label: "Changes requested", cls: "text-amber-600 dark:text-amber-400" },
   review_required: { label: "Review required", cls: "text-muted-foreground" },
} as const;

function Found({
   pr,
   refs,
   prKey,
   onSideChat,
}: {
   pr: PrInfo;
   refs: PrRefs;
   prKey: PrRefKey;
   onSideChat?: () => void;
}) {
   const now = useNow();
   const v = prStateVisual(pr.state, pr.checks);
   const entry = usePrDetails(refs.details, prKey);
   const details = entry.status === "found" ? entry.details : null;
   const url = pr.url || prUrl(prKey);
   const review = details?.review_decision ? REVIEW[details.review_decision] : null;
   const active = pr.state === "open" || pr.state === "draft";
   const conflicts = active && pr.mergeable === "conflicting";
   const behind = active && pr.merge_state === "behind";
   return (
      <div className="flex min-w-0 flex-col gap-2 text-xs text-muted-foreground" data-pr-preview>
         <div className="flex min-w-0 items-center gap-1.5 leading-4">
            <v.Icon
               strokeWidth={2.2}
               className={cn("size-3.5 shrink-0", v.fg)}
               aria-label={v.label}
            />
            <span className="shrink-0 font-mono font-medium text-foreground/90 select-text">
               #{pr.number}
            </span>
            <span className="min-w-0 flex-1 truncate">
               · {repoName(pr.repo)} · {formatRelativeTime(Date.parse(pr.updated_at), now)}
            </span>
            <OpenButton url={url} />
            <DropdownMenu>
               <Tooltip content="More">
                  <DropdownMenuTrigger asChild>
                     <button type="button" aria-label="More" className={ICON_BUTTON}>
                        <Ellipsis className="size-3.5" aria-hidden />
                     </button>
                  </DropdownMenuTrigger>
               </Tooltip>
               <DropdownMenuContent align="end" className="min-w-40">
                  {onSideChat && (
                     <>
                        <DropdownMenuItem onSelect={onSideChat}>
                           <MessageCirclePlus aria-hidden />
                           Side chat here
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                     </>
                  )}
                  <DropdownMenuItem onSelect={() => copy(url)}>
                     <Link aria-hidden />
                     Copy link
                  </DropdownMenuItem>
                  {details?.head_ref && (
                     <DropdownMenuItem onSelect={() => copy(details.head_ref)}>
                        <GitBranch aria-hidden />
                        Copy branch name
                     </DropdownMenuItem>
                  )}
               </DropdownMenuContent>
            </DropdownMenu>
         </div>
         <div
            className={cn(
               "text-ui-sm leading-snug font-semibold select-text",
               pr.state === "closed" ? "text-muted-foreground" : "text-foreground",
            )}
         >
            {pr.title}
         </div>
         <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
            <span
               className={cn(
                  "rounded-full px-1.5 py-px text-[11px] font-medium text-white",
                  v.pill,
               )}
            >
               {v.label}
            </span>
            <span>{pr.author}</span>
            {review && (
               <>
                  <Dot />
                  <span className={review.cls}>{review.label}</span>
               </>
            )}
            {conflicts && (
               <>
                  <Dot />
                  <span className="text-red-600 dark:text-red-400" data-pr-conflicts>
                     Has conflicts
                  </span>
               </>
            )}
            {behind && (
               <>
                  <Dot />
                  <span>Behind base</span>
               </>
            )}
            <Dot />
            <span className="font-mono">
               <span className="text-emerald-600 dark:text-emerald-400">+{pr.additions}</span>{" "}
               <span className="text-red-600 dark:text-red-400">−{pr.deletions}</span>
            </span>
            <Dot />
            <span>{plural(pr.changed_files, "file")}</span>
         </div>
         {details ? (
            <DetailsPart details={details} repo={prKey.repo} conflicts={conflicts} />
         ) : entry.status === "loading" ? (
            <div className="flex animate-pulse flex-col gap-2" data-pr-details="loading">
               <div className="h-4 w-1/2 rounded bg-muted" />
               <div className="h-3 w-full rounded bg-muted" />
               <div className="h-3 w-2/3 rounded bg-muted" />
            </div>
         ) : (
            <p className="text-muted-foreground/80">
               {entry.status === "missing" ? "No details" : "Details could not be loaded"}
            </p>
         )}
      </div>
   );
}

function DetailsPart({
   details,
   repo,
   conflicts,
}: {
   details: PrDetails;
   repo: RepoId;
   conflicts: boolean;
}) {
   return (
      <>
         {(details.base_ref || details.head_ref) && (
            <div className="flex min-w-0 items-center gap-1 font-mono text-[11px]">
               <span className="shrink-0 rounded bg-muted px-1 select-text">
                  {details.base_ref}
               </span>
               <span aria-hidden>←</span>
               <span className="min-w-0 truncate rounded bg-muted px-1 select-text">
                  {details.head_ref}
               </span>
            </div>
         )}
         {details.body ? (
            <ScrollArea className="-mx-3 max-h-[300px]" viewportClassName="max-h-[inherit] px-3">
               <Markdown className="text-xs text-foreground">{details.body}</Markdown>
            </ScrollArea>
         ) : (
            <p className="text-muted-foreground/80">No description</p>
         )}
         <MoreDetails details={details} repo={repo} conflicts={conflicts} />
      </>
   );
}

const ORDER: Record<PrCheck["state"], number> = {
   failed: 0,
   pending: 1,
   expected: 2,
   passed: 3,
   skipped: 4,
};
const AMBER = "text-amber-600 dark:text-amber-400";

/** "12 of 12 passed", "2 failing", "3 pending", "5 expected · 1 skipped": the worst part first; skipped checks do
 * not count as passed. Expected: required checks that have not reported yet. No check ran (all skipped): a muted
 * "skipped". */
export function checksSummary(checks: readonly PrCheck[]): { text: string; cls: string } {
   const n = (s: PrCheck["state"]) => checks.filter((c) => c.state === s).length;
   const failed = n("failed");
   const pending = n("pending");
   const expected = n("expected");
   const skipped = n("skipped");
   const counted = checks.length - skipped;
   if (failed) return { text: `${failed} failing`, cls: "text-red-600 dark:text-red-400" };
   if (pending || expected) {
      const parts = [
         pending && `${pending} pending`,
         expected && `${expected} expected`,
         skipped && `${skipped} skipped`,
      ];
      return { text: parts.filter(Boolean).join(" · "), cls: AMBER };
   }
   if (!counted) return { text: "skipped", cls: "text-muted-foreground" };
   return {
      text: `${n("passed")} of ${counted} passed`,
      cls: "text-emerald-600 dark:text-emerald-400",
   };
}

/** Passed (and skipped) checks beyond this show as one "N passed" row. */
const PASSED_ROWS = 3;

/** The checks: failed first, then pending and expected, then passed (many collapse into one row), then skipped. */
function CheckList({ checks }: { checks: readonly PrCheck[] }) {
   const sorted = [...checks].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
   const open = sorted.filter((c) => ORDER[c.state] < ORDER.passed);
   const done = sorted.filter((c) => ORDER[c.state] >= ORDER.passed);
   const fold = done.length > PASSED_ROWS;
   return (
      <>
         {open.map((c) => (
            <CheckRow key={checkKey(c)} check={c} />
         ))}
         {fold ? (
            <Row icon={<Check className={cn(CHECK_ICON, PASSED)} aria-hidden />}>
               {plural(done.length, "check")}{" "}
               {done.some((c) => c.state === "passed") ? "passed" : "skipped"}
            </Row>
         ) : (
            done.map((c) => <CheckRow key={checkKey(c)} check={c} />)
         )}
      </>
   );
}

/** Names can repeat across workflows; with the URL they rarely do. */
const checkKey = (c: PrCheck) => `${c.state}\n${c.name}\n${c.url ?? ""}`;
const CHECK_ICON = "size-3.5 shrink-0";
const PASSED = "text-emerald-600 dark:text-emerald-400";

function Row({
   icon,
   children,
   url,
   aside,
}: {
   icon: ReactNode;
   children: ReactNode;
   url?: string | null;
   /** Shown at the right end, e.g. "Expected · Required". */
   aside?: ReactNode;
}) {
   const body = (
      <>
         {icon}
         <span className="min-w-0 truncate">{children}</span>
         {aside && (
            <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 text-muted-foreground">
               {aside}
            </span>
         )}
      </>
   );
   const cls = "flex h-6 min-w-0 items-center gap-1.5 rounded-md text-left text-foreground/90";
   return url ? (
      <button
         type="button"
         className={cn(
            cls,
            "-mx-1 px-1 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
         )}
         onClick={() => openExternalUrl(url)}
      >
         {body}
      </button>
   ) : (
      <div className={cls}>{body}</div>
   );
}

function CheckRow({ check: c }: { check: PrCheck }) {
   const icon =
      c.state === "failed" ? (
         <X className={cn(CHECK_ICON, "text-red-600 dark:text-red-400")} aria-label="Failed" />
      ) : c.state === "pending" ? (
         <Circle className={cn(CHECK_ICON, AMBER)} aria-label="Pending" />
      ) : c.state === "expected" ? (
         <Circle className={cn(CHECK_ICON, AMBER)} aria-label="Expected" />
      ) : c.state === "skipped" ? (
         <Circle className={cn(CHECK_ICON, "text-muted-foreground")} aria-label="Skipped" />
      ) : (
         <Check className={cn(CHECK_ICON, PASSED)} aria-label="Passed" />
      );
   const aside = (c.state === "expected" || c.required) && (
      <>
         {c.state === "expected" && <span>Expected</span>}
         {c.required && (
            <span className="rounded border px-1 text-[10px] leading-4" data-check-required>
               Required
            </span>
         )}
      </>
   );
   return (
      <Row icon={icon} url={c.url} aside={aside}>
         <span data-check={c.state}>{c.name}</span>
      </Row>
   );
}

const REVIEW_STATE = {
   approved: "approved",
   changes_requested: "changes requested",
   commented: "commented",
   dismissed: "dismissed",
   pending: "pending",
} as const;

/** "More details": checks, reviewers, linked issues and labels. Open at first when a check failed or the PR has
 * `conflicts`, else closed. None of them: no row. An issue in another repo than the PR's (`repo`) shows as
 * `owner/name#N`. */
function MoreDetails({
   details,
   repo,
   conflicts,
}: {
   details: PrDetails;
   repo: RepoId;
   conflicts: boolean;
}) {
   const { checks, reviews, linked_issues: issues, labels } = details;
   const summary = checks.length ? checksSummary(checks) : null;
   const parts = [
      reviews.length && plural(reviews.length, "reviewer"),
      issues.length && plural(issues.length, "linked issue"),
      labels.length && plural(labels.length, "label"),
   ].filter(Boolean);
   if (!summary && !parts.length) return null;
   const failed = checks.some((c) => c.state === "failed");
   return (
      <Collapsible
         defaultOpen={failed || conflicts}
         className="group/more -mx-3 border-t px-3 pt-1.5"
         data-pr-more
      >
         <CollapsibleTrigger className="flex h-6 w-full min-w-0 items-center gap-1 rounded-md text-left text-foreground/90 outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight
               className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/more:rotate-90"
               aria-hidden
            />
            <span className="shrink-0 font-medium">More details</span>
            {/* Kept in the layout while open (ADR 0046). */}
            <span
               className="ml-auto min-w-0 truncate pl-2 text-muted-foreground group-data-[state=open]/more:invisible"
               data-more-summary
            >
               {summary && <span className={summary.cls}>{summary.text}</span>}
               {summary && parts.length > 0 && " · "}
               {parts.join(" · ")}
            </span>
         </CollapsibleTrigger>
         <CollapsibleContent className="flex flex-col gap-2 pt-1.5 pb-0.5">
            {summary && (
               <Section
                  label="Checks"
                  aside={
                     <span className={summary.cls} data-checks-summary>
                        {summary.text}
                     </span>
                  }
               >
                  <CheckList checks={checks} />
               </Section>
            )}
            {reviews.length > 0 && (
               <Section label="Reviewers">
                  {reviews.map((r) => (
                     <div key={r.author} className="flex h-6 min-w-0 items-center gap-1.5">
                        <span className="min-w-0 truncate text-foreground/90 select-text">
                           {r.author}
                        </span>
                        <span
                           className={cn(
                              "ml-auto shrink-0",
                              r.state === "approved" && "text-emerald-600 dark:text-emerald-400",
                              r.state === "changes_requested" &&
                                 "text-amber-600 dark:text-amber-400",
                           )}
                        >
                           {REVIEW_STATE[r.state]}
                        </span>
                     </div>
                  ))}
               </Section>
            )}
            {issues.length > 0 && (
               <Section label="Linked issues">
                  {issues.map((i) => (
                     <Row key={i.url} icon={null} url={i.url}>
                        <span className="font-mono">
                           {i.repo && !sameRepo(i.repo, repo) ? repoName(i.repo) : ""}#{i.number}
                        </span>
                        {i.title && <span className="ml-1">{i.title}</span>}
                     </Row>
                  ))}
               </Section>
            )}
            {labels.length > 0 && (
               <Section label="Labels">
                  <div className="flex flex-wrap gap-1">
                     {labels.map((l) => (
                        <span
                           key={l}
                           className="rounded-full border px-1.5 text-[11px] text-foreground/90"
                        >
                           {l}
                        </span>
                     ))}
                  </div>
               </Section>
            )}
         </CollapsibleContent>
      </Collapsible>
   );
}

function Section({
   label,
   aside,
   children,
}: {
   label: string;
   /** Right of the label, e.g. the checks summary. */
   aside?: ReactNode;
   children: ReactNode;
}) {
   return (
      <div className="flex min-w-0 flex-col gap-0.5">
         <div className="flex min-w-0 items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <span className="shrink-0">{label}</span>
            {aside && <span className="ml-auto min-w-0 truncate pl-2 font-normal">{aside}</span>}
         </div>
         {children}
      </div>
   );
}
