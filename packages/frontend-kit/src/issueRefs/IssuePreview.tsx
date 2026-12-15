// The preview of one Linear issue (ADR 0045): header with actions, title, meta chips, the whole
// description as Markdown, and "More details" with its related issues. The content only: the
// Frontend puts it in its popover and says which related issues it already shows.
import { type LinearIssue, type LinearIssueRef, openExternalUrl } from "@harness/api";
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
import { ChevronRight, Ellipsis, ExternalLink, Link, MessageCirclePlus, Plus } from "lucide-react";
import { useCallback, useRef, useSyncExternalStore } from "react";
import { plural } from "../lib/plural";
import { formatRelativeTime, useNow } from "../lib/time";
import { Markdown } from "../markdown/Markdown";
import { IssueChipView, IssueMeta, type IssueRefs, useIssue } from "./issueRefs";
import { IssueStateIcon, issueStateVisual } from "./issueState";

/** How a related issue is related: `parent`, `blocked_by` (it blocks this one), `blocks`, `children`. */
export type IssueRelation = "parent" | "blocked_by" | "blocks" | "children";

/** What the Frontend shows of related issues: `placed` (already shown, e.g. on the board) or an Add button. */
export type IssuePreviewRelated = {
   placed: (key: string) => boolean;
   /** The muted text of a placed issue. Default "on board". */
   placedLabel?: string;
   add: (ref: LinearIssueRef, relation: IssueRelation) => void;
   /** A click on a placed issue's row (e.g. select it); optional. */
   show?: (key: string) => void;
};

/**
 * The preview of issue `issueKey`: loading shows the key and a skeleton; missing or no access the
 * key, "No access" and Open in Linear (`url`). Not connected: nothing. `onSideChat` adds "Side chat
 * here" to the ⋯ menu.
 */
export function IssuePreview({
   refs,
   issueKey,
   url,
   related,
   onSideChat,
}: {
   refs: IssueRefs;
   issueKey: string;
   /** The link as written; Open in Linear uses it when the issue is not known. */
   url: string;
   related?: IssuePreviewRelated;
   onSideChat?: () => void;
}) {
   const key = issueKey.toUpperCase();
   const entry = useIssue(refs, key);
   if (entry.status === "unavailable") return null;
   if (entry.status === "found")
      return <Found issue={entry.issue} refs={refs} related={related} onSideChat={onSideChat} />;
   if (entry.status === "loading")
      return (
         <div className="flex animate-pulse flex-col gap-2" data-issue-preview="loading">
            <div className="font-mono text-xs text-muted-foreground">{key}</div>
            <div className="h-4 w-3/4 rounded bg-muted" />
            <div className="h-3 w-1/2 rounded bg-muted" />
            <div className="h-3 w-2/3 rounded bg-muted" />
         </div>
      );
   return (
      <div className="flex items-center gap-2 text-xs" data-issue-preview="no-access">
         <span className="font-mono font-medium text-foreground/90 select-text">{key}</span>
         <span className="min-w-0 flex-1 truncate text-muted-foreground">No access</span>
         <OpenButton url={url} />
      </div>
   );
}

const ICON_BUTTON =
   "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground";

function OpenButton({ url }: { url: string }) {
   return (
      <Tooltip content="Open in Linear">
         <button
            type="button"
            aria-label="Open in Linear"
            className={ICON_BUTTON}
            onClick={() => openExternalUrl(url)}
         >
            <ExternalLink className="size-3.5" aria-hidden />
         </button>
      </Tooltip>
   );
}

function Found({
   issue,
   refs,
   related,
   onSideChat,
}: {
   issue: LinearIssue;
   refs: IssueRefs;
   related?: IssuePreviewRelated;
   onSideChat?: () => void;
}) {
   const now = useNow();
   const v = issueStateVisual(issue.state);
   const where = issue.project ?? refs.workspace?.name ?? issue.team.name;
   return (
      <div className="flex min-w-0 flex-col gap-2 text-xs text-muted-foreground" data-issue-preview>
         <div className="flex min-w-0 items-center gap-1.5 leading-4">
            <span className="flex shrink-0" title={issue.state.name}>
               <IssueStateIcon
                  kind={v.kind}
                  className={cn("size-3.5", v.fg)}
                  label={issue.state.name}
               />
            </span>
            <span className="shrink-0 font-mono font-medium text-foreground/90 select-text">
               {issue.identifier}
            </span>
            <span className="min-w-0 flex-1 truncate">
               · {where} · {formatRelativeTime(Date.parse(issue.updated_at), now)}
            </span>
            <OpenButton url={issue.url} />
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
                  <DropdownMenuItem
                     onSelect={() => void navigator.clipboard?.writeText(issue.url).catch(() => {})}
                  >
                     <Link aria-hidden />
                     Copy link
                  </DropdownMenuItem>
               </DropdownMenuContent>
            </DropdownMenu>
         </div>
         <div className="text-ui-sm leading-snug font-semibold text-foreground select-text">
            {issue.title}
         </div>
         <IssueMeta issue={issue} state project={false} details />
         {issue.description?.trim() ? (
            <ScrollArea className="-mx-3 max-h-[300px]" viewportClassName="max-h-[inherit] px-3">
               <Markdown className="text-xs text-foreground">{issue.description}</Markdown>
            </ScrollArea>
         ) : (
            <p className="text-muted-foreground/80">No description</p>
         )}
         <MoreDetails issue={issue} refs={refs} related={related} />
      </div>
   );
}

/** "Parent · 1 blocker · 2 sub-issues": only the parts that exist. */
function summaryOf(issue: LinearIssue): string {
   const parts: string[] = [];
   if (issue.parent) parts.push("Parent");
   const by = issue.blocked_by?.length ?? 0;
   if (by) parts.push(plural(by, "blocker"));
   const blocks = issue.blocks?.length ?? 0;
   if (blocks) parts.push(`blocks ${blocks}`);
   const kids = issue.children?.length ?? 0;
   if (kids) parts.push(plural(kids, "sub-issue"));
   return parts.join(" · ");
}

/** "More details", closed at first: the parent, blockers, blocked issues and sub-issues. None: no row. */
function MoreDetails({
   issue,
   refs,
   related,
}: {
   issue: LinearIssue;
   refs: IssueRefs;
   related?: IssuePreviewRelated;
}) {
   const summary = summaryOf(issue);
   if (!summary) return null;
   const section = (label: string, list: readonly LinearIssueRef[], rel: IssueRelation) =>
      list.length > 0 && (
         <Section key={rel} label={label} list={list} rel={rel} refs={refs} related={related} />
      );
   return (
      <Collapsible className="group/more -mx-3 border-t px-3 pt-1.5">
         <CollapsibleTrigger className="flex h-6 w-full min-w-0 items-center gap-1 rounded-md text-left text-foreground/90 outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight
               className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/more:rotate-90"
               aria-hidden
            />
            <span className="shrink-0 font-medium">More details</span>
            {/* Kept in the layout while open (ADR 0046). */}
            <span className="ml-auto min-w-0 truncate pl-2 text-muted-foreground group-data-[state=open]/more:invisible">
               {summary}
            </span>
         </CollapsibleTrigger>
         <CollapsibleContent className="flex flex-col gap-2 pt-1.5 pb-0.5">
            {section("Parent", issue.parent ? [issue.parent] : [], "parent")}
            {section("Blocked by", issue.blocked_by ?? [], "blocked_by")}
            {section("Blocks", issue.blocks ?? [], "blocks")}
            {section("Sub-issues", issue.children ?? [], "children")}
         </CollapsibleContent>
      </Collapsible>
   );
}

/** "N of M done" of sub-issues once each is known; "" before. A string, so the snapshot stays stable. */
function useDone(refs: IssueRefs, list: readonly LinearIssueRef[], on: boolean): string {
   return useSyncExternalStore(refs.store.subscribe, () => {
      if (!on) return "";
      let done = 0;
      for (const r of list) {
         const e = refs.store.peek(r.identifier.toUpperCase());
         if (e?.status !== "found") return "";
         if (e.issue.state.type === "completed") done++;
      }
      return `${done} of ${list.length} done`;
   });
}

function Section({
   label,
   list,
   rel,
   refs,
   related,
}: {
   label: string;
   list: readonly LinearIssueRef[];
   rel: IssueRelation;
   refs: IssueRefs;
   related?: IssuePreviewRelated;
}) {
   const done = useDone(refs, list, rel === "children");
   return (
      <div className="flex min-w-0 flex-col gap-0.5" data-section={rel}>
         <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <span>{label}</span>
            {done && <span className="ml-auto font-normal">{done}</span>}
         </div>
         {list.map((r) => (
            <RelatedRow key={r.identifier} ref_={r} rel={rel} refs={refs} related={related} />
         ))}
      </div>
   );
}

function RelatedRow({
   ref_: r,
   rel,
   refs,
   related,
}: {
   ref_: LinearIssueRef;
   rel: IssueRelation;
   refs: IssueRefs;
   related?: IssuePreviewRelated;
}) {
   const key = r.identifier.toUpperCase();
   const placed = related?.placed(key) ?? false;
   const show = placed && related?.show ? () => related.show!(key) : undefined;
   const placedLabel = related?.placedLabel ?? "on board";
   const row = useRef<HTMLDivElement>(null);
   // The hover card opens beside the preview (its popover's edge), level with this row.
   const anchorRect = useCallback(() => {
      const el = row.current;
      if (!el) return new DOMRect();
      const r = el.getBoundingClientRect();
      const edge = (
         el.closest("[data-radix-popper-content-wrapper]") ?? el
      ).getBoundingClientRect();
      return new DOMRect(edge.left, r.top, edge.width, r.height);
   }, []);
   return (
      <div ref={row} className="flex h-6 min-w-0 items-center gap-1.5" data-related={key}>
         {/* The chip as in messages: hover shows the issue's card, beside the row. One inline line,
             so icon, key and title share a baseline. */}
         <span className="min-w-0 flex-1 truncate leading-6">
            <IssueChipView
               refs={refs}
               issueKey={key}
               url={r.url}
               side="right"
               anchorRect={anchorRect}
               className="max-w-full bg-transparent px-0"
            />
         </span>
         {related &&
            (placed ? (
               show ? (
                  <button
                     type="button"
                     aria-label={`Show ${key} on the board`}
                     className="shrink-0 rounded-md px-1 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                     onClick={show}
                  >
                     {placedLabel}
                  </button>
               ) : (
                  <span className="shrink-0 text-muted-foreground">{placedLabel}</span>
               )
            ) : (
               <button
                  type="button"
                  aria-label={`Add ${key}`}
                  className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded-md border px-1.5 text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => related.add(r, rel)}
               >
                  <Plus className="size-3" aria-hidden />
                  Add
               </button>
            ))}
      </div>
   );
}
