// Linear issue chips (ADR 0033 kit area `issueRefs`): one lookup store per provider, the chip, its popover, the card.
import {
   createIssueSearch,
   createIssueStore,
   errText,
   type IssueEntry,
   type IssueSearch,
   type IssueStore,
   issueToNewTask,
   type LinearIssue,
   type LinearStatus,
   type LinearWorkspace,
   openExternalUrl,
   type SessionApi,
   shortUrl,
   type TaskSummary,
   taskForIssue,
} from "@harness/api";
import { cn, Popover, PopoverAnchor, PopoverContent, Tooltip, useCopied } from "@harness/ui";
import { Box, Check, Copy, ExternalLink, ListPlus, SquareArrowOutUpRight } from "lucide-react";
import {
   createContext,
   type ReactNode,
   useCallback,
   useContext,
   useEffect,
   useLayoutEffect,
   useMemo,
   useReducer,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import { formatRelativeTime, useNow } from "../lib/time";
import { LinkChip } from "../links/LinkChip";
import { chipClick, chipLook, chipOpen, chipPopover, closedChip } from "../prRefs/prChip";
import type { RegisterEscape } from "../prRefs/prRefs";
import { OpenTask } from "../tasks/openTask";
import { IssueStateIcon, issueStateVisual, PriorityBars } from "./issueState";

/** What a provider needs: the Linear calls, and (optional) Tasks for "Import as task". A `SessionApi` has all. */
export type IssueRefsApi = Pick<
   SessionApi,
   "linearStatus" | "lookupIssues" | "searchIssues" | "onLinearChanged"
> &
   Partial<Pick<SessionApi, "taskStore" | "createTask">>;

export type IssueRefs = {
   store: IssueStore;
   search: IssueSearch;
   /** Null while loading (and when the status could not be read). */
   status: LinearStatus | null;
   /** The status was read, or reading it failed (then: not connected, read again later). False while loading. */
   ready: boolean;
   /** Team keys whose bare keys (`HAR-12`) chip; Linear URLs always do. */
   prefixes: readonly string[];
   /** A key is set and Linear accepted it. Not connected: chips show only the key and never look issues up. */
   connected: boolean;
   workspace: LinearWorkspace | null;
   /** Tasks, for "Import as task" / "Open task"; null when the api has none. */
   tasks: Pick<SessionApi, "taskStore" | "createTask"> | null;
};

const IssueRefsContext = createContext<IssueRefs | null>(null);

/** The provider's issue refs; null outside an `IssueRefProvider` (chips stay text or link chips). */
export const useIssueRefs = () => useContext(IssueRefsContext);

const NO_PREFIXES: readonly string[] = [];
const NOT_LOADED = { status: null, ready: false };
const FAILED = { status: null, ready: true };
/** Checks of the status while Linear can't be reached: 10 s, doubling to 2 min. */
const RETRY_FIRST = 10_000;
const RETRY_MAX = 120_000;

/**
 * Issue chips for one Session (or board): one lookup store and search, the Linear status (prefixes, workspace). Reads
 * the status again and drops cached issues and searches on `LinearChanged` (a key or settings change in any window).
 * While Linear can't be reached (a key, not rejected, with an error) it reads the status again, backing off.
 */
export function IssueRefProvider({ api, children }: { api: IssueRefsApi; children: ReactNode }) {
   const store = useMemo(() => createIssueStore(api), [api]);
   const search = useMemo(() => createIssueSearch(api, store), [api, store]);
   // `ready`: the status was read or the read failed (then `status` is null: not connected).
   const [{ status, ready }, setLoaded] = useState<{ status: LinearStatus | null; ready: boolean }>(
      NOT_LOADED,
   );
   useEffect(() => {
      let live = true;
      let seq = 0;
      let retry: ReturnType<typeof setTimeout> | undefined;
      let wait = RETRY_FIRST;
      const load = (refresh?: boolean) => {
         const mine = ++seq;
         clearTimeout(retry);
         const again = () => {
            retry = setTimeout(() => load(true), wait);
            wait = Math.min(RETRY_MAX, wait * 2);
         };
         // A thrown error (an api without Linear) also ends as "no status": not connected, read again later.
         Promise.resolve()
            .then(() => (refresh ? api.linearStatus(true) : api.linearStatus()))
            .then(
               (s) => {
                  if (!live || mine !== seq) return;
                  setLoaded({ status: s, ready: true });
                  if (s.connected && s.error) again();
                  else wait = RETRY_FIRST;
               },
               () => {
                  if (!live || mine !== seq) return;
                  setLoaded(FAILED);
                  again();
               },
            );
      };
      setLoaded(NOT_LOADED);
      load();
      const off = Promise.resolve().then(() =>
         api.onLinearChanged(() => {
            store.clear();
            search.clear();
            wait = RETRY_FIRST;
            load();
         }),
      );
      return () => {
         live = false;
         clearTimeout(retry);
         void off.then(
            (f) => f(),
            () => {},
         );
      };
   }, [api, store, search]);
   const tasks = api.taskStore && api.createTask ? api : null;
   // The same array while its keys stay the same: Markdown rebuilds its plugins (and re-parses) on a new one.
   const joined = status?.settings.prefixes?.join("\n") ?? "";
   const prefixes = useMemo(() => (joined ? joined.split("\n") : NO_PREFIXES), [joined]);
   const value = useMemo<IssueRefs>(
      () => ({
         store,
         search,
         status,
         ready,
         prefixes,
         connected: !!status?.connected,
         workspace: status?.workspace ?? null,
         tasks: tasks as IssueRefs["tasks"],
      }),
      [store, search, status, ready, prefixes, tasks],
   );
   return <IssueRefsContext.Provider value={value}>{children}</IssueRefsContext.Provider>;
}

const LOADING: IssueEntry = { status: "loading" };
const UNAVAILABLE: IssueEntry = { status: "unavailable" };

/**
 * An issue's entry; asks for it on mount and at every change of the store: a request of a fresh entry does nothing,
 * an expired one (the store wakes its listeners then) or a cleared one is looked up again. Before the status is known:
 * loading. Not connected: unavailable, and nothing is asked.
 */
export function useIssue(refs: IssueRefs, key: string): IssueEntry {
   const id = key.toUpperCase();
   const { store, connected, ready } = refs;
   const peek = useCallback(() => store.peek(id), [store, id]);
   const entry = useSyncExternalStore(store.subscribe, peek);
   useEffect(() => {
      if (!connected) return;
      store.request(id);
      return store.subscribe(() => store.request(id));
   }, [store, id, connected]);
   if (!ready) return LOADING;
   return connected ? entry : UNAVAILABLE;
}

/** The issue's web page: its own URL, else built from the workspace; null when neither is known. */
const issueUrl = (key: string, ws: LinearWorkspace | null) =>
   ws ? `https://linear.app/${ws.url_key}/issue/${key}` : null;

const OPEN_DELAY = 300;
/** Time to move the mouse from the chip into its popover. */
const CLOSE_DELAY = 300;

/**
 * A Linear issue ref as a chip: state icon, key, title. Without a provider: `fallback`, else a link chip for a URL, else
 * the text. `plain`: a span with no popover and no click (inside a row that is itself a button, a hover card);
 * `bare` (implies `plain`): text only, no background and no hover look (a canvas link that draws its own frame);
 * `compact`: no title. In messages a link (popover on hover/focus), in the prompt (`prompt`) a span.
 */
export function IssueChip({
   issueKey,
   url,
   raw,
   compact,
   plain,
   bare,
   fallback,
   className,
}: {
   issueKey: string;
   url?: string | null;
   /** The text as written; shown without a provider. Default the key. */
   raw?: string;
   compact?: boolean;
   plain?: boolean;
   bare?: boolean;
   fallback?: ReactNode;
   className?: string;
}) {
   const refs = useIssueRefs();
   if (!refs) {
      if (fallback !== undefined) return fallback;
      return url ? <LinkChip url={url} /> : (raw ?? issueKey);
   }
   return (
      <IssueChipView
         refs={refs}
         issueKey={issueKey}
         url={url}
         compact={compact}
         plain={plain || bare}
         bare={bare}
         className={className}
      />
   );
}

/**
 * The chip of one issue. Found: state icon + mono key + title, popover with the card and actions on hover; click (or
 * Enter/Space on a message chip) pins it; Cmd/Ctrl+click opens Linear. Loading: a gray dot + key. Missing or no
 * access: key only, dashed border. Not connected or the lookup failed: key only, the popover says to connect.
 * In the prompt (`prompt`) a span: `active` (caret next to it) opens the popover above, `onEscape` lets Esc close it
 * first, a click puts the caret on the clicked side (`onCaret`).
 */
export function IssueChipView({
   refs,
   issueKey,
   url: exact,
   compact,
   plain,
   bare,
   className,
   prompt,
}: {
   refs: IssueRefs;
   issueKey: string;
   url?: string | null;
   compact?: boolean;
   plain?: boolean;
   bare?: boolean;
   className?: string;
   prompt?: {
      active: boolean;
      onEscape?: RegisterEscape;
      onCaret?: (side: "before" | "after") => void;
   };
}) {
   const key = issueKey.toUpperCase();
   const entry = useIssue(refs, key);
   const [state, dispatch] = useReducer(chipPopover, closedChip);
   const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
   const close = () => {
      clearTimeout(timer.current);
      dispatch({ type: "close" });
   };
   const chipRef = useRef<HTMLElement>(null);
   const contentRef = useRef<HTMLDivElement>(null);
   const active = !!prompt?.active;
   const open = chipOpen(state, active);
   const openRef = useRef(open);
   openRef.current = open;
   useEffect(() => () => clearTimeout(timer.current), []);
   useEffect(() => {
      if (!active) dispatch({ type: "inactive" });
   }, [active]);
   const onEscape = prompt?.onEscape;
   useEffect(
      () =>
         onEscape?.(() => {
            if (!openRef.current) return false;
            clearTimeout(timer.current);
            dispatch({ type: "close" });
            return true;
         }),
      [onEscape],
   );

   const issue = entry.status === "found" ? entry.issue : null;
   const offline = entry.status === "unavailable";
   const missing = entry.status === "missing" || entry.status === "no_access";
   const popover = !plain && (!!issue || offline);
   const url = exact || issue?.url || issueUrl(key, refs.workspace);
   const v = issue ? issueStateVisual(issue.state) : null;
   const hover = (on: boolean, ms: number) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => dispatch({ type: "hover", on }), ms);
   };
   const show = {
      onMouseEnter: () => hover(true, OPEN_DELAY),
      onMouseLeave: () => hover(false, CLOSE_DELAY),
   };
   const toggle = (keyboard: boolean) => {
      clearTimeout(timer.current);
      const pinning = !state.pinned;
      dispatch({ type: "toggle" });
      if (keyboard && pinning)
         setTimeout(() => contentRef.current?.querySelector("button")?.focus());
   };
   const onClick = (e: React.MouseEvent) => {
      // A message chip is a link: never let the browser (or Tauri's opener) follow it.
      if (!prompt) e.preventDefault();
      if (chipClick(e) === "open" || (!popover && !prompt)) {
         e.preventDefault();
         close();
         if (url) openExternalUrl(url);
         return;
      }
      if (prompt?.onCaret) {
         const r = e.currentTarget.getBoundingClientRect();
         prompt.onCaret(e.clientX < r.left + r.width / 2 ? "before" : "after");
      }
      // Enter on a link fires a click with detail 0.
      if (popover) toggle(!prompt && e.detail === 0);
   };
   const cls = bare
      ? cn(
           "inline-block truncate align-bottom",
           missing && "text-muted-foreground",
           "cursor-default",
           className,
        )
      : cn(
           "inline-block max-w-[min(100%,26rem)] truncate align-bottom",
           chipLook(!!prompt),
           missing
              ? "border border-dashed border-muted-foreground/50 bg-transparent px-[2px]"
              : (v?.hoverBg ?? "hover:bg-zinc-500/20 focus-visible:bg-zinc-500/20"),
           !plain && (active || open) && (v?.activeBg ?? "bg-zinc-500/20"),
           plain && "cursor-default",
           className,
        );
   const body = (
      <>
         {issue ? (
            <IssueStateIcon
               kind={v!.kind}
               className={cn("mr-[3px] inline size-[13px] align-[-2px]", v!.fg)}
            />
         ) : entry.status === "loading" ? (
            <span
               className="mr-[4px] ml-[1px] inline-block size-[7px] rounded-full bg-muted-foreground/40 align-[1px]"
               aria-hidden
            />
         ) : null}
         <span className="font-mono text-[0.9em]">{key}</span>
         {issue && !compact && <span className="ml-1 text-foreground/80">{issue.title}</span>}
      </>
   );
   const label = issue
      ? `${key} ${issue.title}, ${issue.state.name}`
      : missing
        ? `${key}, ${entry.status === "no_access" ? "no access" : "not found"} in Linear`
        : key;
   let chip: React.ReactElement;
   if (plain)
      chip = (
         <span className={cls} data-issue-chip role="img" aria-label={label}>
            {body}
         </span>
      );
   else if (prompt)
      chip = (
         <span
            ref={chipRef}
            className={cls}
            data-issue-chip
            onClick={onClick}
            {...(popover && show)}
         >
            {body}
         </span>
      );
   else
      chip = (
         <a
            ref={chipRef as React.Ref<HTMLAnchorElement>}
            href={url ?? undefined}
            // No URL (a bare key, no workspace): not a link, so make it focusable for its popover.
            {...(!url && popover && { tabIndex: 0, role: "button" })}
            target="_blank"
            rel="noreferrer"
            data-not-typeset
            data-issue-chip
            aria-label={label}
            className={cls}
            onClick={onClick}
            {...(popover && {
               ...show,
               "aria-haspopup": "dialog" as const,
               "aria-expanded": open,
               onKeyDown: (e: React.KeyboardEvent) => {
                  // Enter on a link fires a click; without a URL it does not.
                  if (e.key !== " " && (url || e.key !== "Enter")) return;
                  e.preventDefault();
                  toggle(true);
               },
               onFocus: () => hover(true, 0),
               onBlur: (e: React.FocusEvent) =>
                  !contentRef.current?.contains(e.relatedTarget as Node | null) && hover(false, 0),
            })}
         >
            {body}
         </a>
      );
   if (missing)
      return (
         <Tooltip
            content={
               entry.status === "no_access"
                  ? "Linear: no access to this issue"
                  : "Linear: no such issue"
            }
         >
            {chip}
         </Tooltip>
      );
   if (!popover) return chip;
   return (
      <Popover open={open} onOpenChange={(o) => !o && close()}>
         <PopoverAnchor asChild>{chip}</PopoverAnchor>
         <PopoverContent
            ref={contentRef}
            role="dialog"
            aria-label={issue ? `${key}: ${issue.title}` : key}
            side={prompt ? "top" : "bottom"}
            align="center"
            className="w-[360px] max-w-[calc(100vw-16px)] px-3 py-2.5"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onInteractOutside={(e) =>
               chipRef.current?.contains(e.target as Node) && e.preventDefault()
            }
            onEscapeKeyDown={(e) => {
               if (prompt && (document.activeElement as HTMLElement | null)?.isContentEditable)
                  return e.preventDefault();
               if (contentRef.current?.contains(document.activeElement)) chipRef.current?.focus();
            }}
            onMouseEnter={() => hover(true, 0)}
            onMouseLeave={show.onMouseLeave}
         >
            {issue ? (
               <IssuePopover
                  issue={issue}
                  refs={refs}
                  link={url ?? issue.url}
                  onOpen={() => (close(), openExternalUrl(url ?? issue.url))}
               />
            ) : (
               <ConnectHint issueKey={key} status={refs.status} />
            )}
         </PopoverContent>
      </Popover>
   );
}

/** The popover of an issue that cannot be looked up: Linear not connected (or the lookup failed). */
function ConnectHint({ issueKey, status }: { issueKey: string; status: LinearStatus | null }) {
   const connected = !!status?.connected;
   return (
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
         <div className="font-mono font-medium text-foreground select-text">{issueKey}</div>
         <p>
            {connected
               ? "Linear can't be reached right now, so this issue can't be shown."
               : "Connect Linear in Settings › Integrations to see this issue here."}
         </p>
         {status?.error && <p className="text-destructive select-text">{status.error}</p>}
      </div>
   );
}

const Dot = () => <span aria-hidden>·</span>;

/** The start of a Markdown description as plain lines: no headings, list marks, emphasis or code ticks. */
export function plainExcerpt(md: string): string {
   return md
      .split("\n")
      .map((l) =>
         l
            .trim()
            .replace(/^(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+|>\s*)/, "")
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/[*_`~]/g, ""),
      )
      .filter(Boolean)
      .join("\n");
}

const META = "inline-flex h-5 max-w-full items-center gap-1 rounded-md border px-1.5 text-[11px]";

/** The issue's facts as small chips: priority, assignee, project, labels. The state is the header icon. */
export function IssueMeta({ issue, className }: { issue: LinearIssue; className?: string }) {
   return (
      <div className={cn("flex min-w-0 flex-wrap items-center gap-1", className)}>
         {issue.priority > 0 && (
            <span className={META}>
               <PriorityBars priority={issue.priority} className="size-3 text-muted-foreground" />
               {issue.priority_label}
            </span>
         )}
         {issue.assignee && (
            <span className={META}>
               <span
                  className="grid size-3.5 place-items-center rounded-full bg-muted text-[8px] font-semibold text-foreground/80"
                  aria-hidden
               >
                  {initials(issue.assignee)}
               </span>
               <span className="truncate">{issue.assignee}</span>
            </span>
         )}
         {issue.project && (
            <span className={META}>
               <Box className="size-3 shrink-0" aria-hidden />
               <span className="truncate">{issue.project}</span>
            </span>
         )}
         {issue.labels.map((l) => (
            <span key={l.name} className={META}>
               <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: l.color }}
                  aria-hidden
               />
               <span className="truncate">{l.name}</span>
            </span>
         ))}
      </div>
   );
}

const initials = (name: string) =>
   name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("");

/** The line height of an element in px (its font size times 1.2 when the CSS says "normal"). */
function lineHeightOf(el: HTMLElement): number {
   const cs = getComputedStyle(el);
   const lh = Number.parseFloat(cs.lineHeight);
   return Number.isFinite(lh) && lh > 0 ? lh : (Number.parseFloat(cs.fontSize) || 12) * 1.2;
}

/**
 * For a card in a box of fixed height (`fill`): how many whole description lines fit in the space
 * left (at most `max`), and whether the footer fits. Re-measured when the card or any of its rows
 * resizes (a title that wraps, a label added, the box); `parts` names the rows shown, so a row that
 * appears later is watched too. Without `ResizeObserver` (tests) it keeps `max` lines and the footer.
 */
function useFill(enabled: boolean, max: number, parts: string) {
   const root = useRef<HTMLDivElement>(null);
   const box = useRef<HTMLDivElement>(null);
   const foot = useRef<HTMLDivElement>(null);
   const [fit, setFit] = useState({ lines: max, footer: true });
   // biome-ignore lint/correctness/useExhaustiveDependencies: `parts`: watch the rows again when one appears or goes.
   useLayoutEffect(() => {
      const r = root.current;
      if (!enabled || !r || typeof ResizeObserver === "undefined") return;
      const measure = () => {
         const b = box.current;
         const lines = b
            ? Math.min(max, Math.max(0, Math.floor(b.clientHeight / lineHeightOf(b))))
            : 0;
         const f = foot.current;
         // The footer sits in the layout even when hidden, so this stays stable. Compare boxes, not
         // offsetTop: that is measured from the nearest positioned ancestor, not from `r`.
         const footer =
            !f || f.getBoundingClientRect().bottom <= r.getBoundingClientRect().bottom + 1;
         setFit((p) => (p.lines === lines && p.footer === footer ? p : { lines, footer }));
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(r);
      for (const row of r.children) ro.observe(row);
      return () => ro.disconnect();
   }, [enabled, max, parts]);
   return { root, box, foot, ...fit };
}

/**
 * The card of one issue, everything but actions: state icon (its name on hover), `KEY · Workspace / Team · age`; title; meta chips (no state); the
 * description's first lines (`lines`, default 3); `footer`: the short URL. For the chip's popover and a board's link card.
 * With `fill` the card fills a box of fixed height: header, title, chips and footer keep their size, the description
 * shows only the whole lines that fit (none when none fit), then the footer drops, then the rest is clipped.
 */
export function IssueCardBody({
   issue,
   workspace,
   lines = 3,
   footer = false,
   fill = false,
   headerClassName,
   className,
}: {
   issue: LinearIssue;
   /** The workspace name, shown before the team. */
   workspace?: string | null;
   /** The most description lines. */
   lines?: number;
   footer?: boolean;
   fill?: boolean;
   /** Added to the header row, e.g. space for a button over the corner. */
   headerClassName?: string;
   className?: string;
}) {
   const now = useNow();
   const v = issueStateVisual(issue.state);
   const excerpt = issue.description ? plainExcerpt(issue.description) : "";
   const m = useFill(fill, lines, `${!!excerpt}${footer}`);
   const shown = fill ? m.lines : lines;
   const fixed = fill ? "shrink-0" : "";
   return (
      <div
         ref={m.root}
         className={cn(
            "flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground",
            fill && "overflow-hidden",
            className,
         )}
      >
         <div className={cn("flex min-w-0 items-center gap-1.5 leading-4", fixed, headerClassName)}>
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
            <Dot />
            <span className="min-w-0 truncate">
               {workspace ? `${workspace} / ` : ""}
               {issue.team.name}
            </span>
            <Dot />
            <span className="shrink-0">
               {formatRelativeTime(Date.parse(issue.updated_at), now)}
            </span>
         </div>
         <div
            className={cn(
               "line-clamp-2 text-ui-sm leading-snug font-semibold text-foreground select-text",
               fixed,
            )}
         >
            {issue.title}
         </div>
         <IssueMeta issue={issue} className={fixed} />
         {excerpt &&
            (fill ? (
               <div ref={m.box} className="min-h-0 flex-1 overflow-hidden">
                  {shown > 0 && <Excerpt text={excerpt} lines={shown} />}
               </div>
            ) : (
               <Excerpt text={excerpt} lines={lines} />
            ))}
         {footer && (
            <div
               ref={m.foot}
               className={cn(
                  "truncate font-mono text-[11px] text-muted-foreground/80 select-text",
                  fixed,
                  fill && !m.footer && "invisible",
               )}
            >
               {shortUrl(issue.url)}
            </div>
         )}
      </div>
   );
}

function Excerpt({ text, lines }: { text: string; lines: number }) {
   return (
      <p
         data-lines={lines}
         className="whitespace-pre-line select-text"
         style={{
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: lines,
            overflow: "hidden",
         }}
      >
         {text}
      </p>
   );
}

/** The issue's card and its actions: Open in Linear, Copy link, Import as task (or Open task tN when one links it). */
export function IssuePopover({
   issue,
   refs,
   link,
   onOpen,
}: {
   issue: LinearIssue;
   refs: IssueRefs;
   /** What "Copy link" copies; default the issue's URL. */
   link?: string;
   onOpen: () => void;
}) {
   return (
      <div className="flex flex-col gap-1.5">
         <IssueCardBody issue={issue} workspace={refs.workspace?.name} />
         <div className="-mx-1.5 flex flex-wrap items-center gap-0.5 text-xs">
            <Action icon={ExternalLink} label="Open in Linear" onClick={onOpen} />
            <CopyAction text={link || issue.url} />
            {refs.tasks && <TaskAction issue={issue} tasks={refs.tasks} />}
         </div>
      </div>
   );
}

/** "Open task tN" when a Task links the issue, else "Import as task" (creates it, then opens it). */
function TaskAction({
   issue,
   tasks,
}: {
   issue: LinearIssue;
   tasks: NonNullable<IssueRefs["tasks"]>;
}) {
   const openTask = useContext(OpenTask);
   const list = useSyncExternalStore<TaskSummary[] | null>(
      tasks.taskStore.subscribe,
      tasks.taskStore.peek,
   );
   const [busy, setBusy] = useState(false);
   const [error, setError] = useState<string | null>(null);
   const linked = list ? taskForIssue(list, issue.url) : undefined;
   if (!list) return null;
   if (linked)
      return openTask ? (
         <Action
            icon={SquareArrowOutUpRight}
            label={`Open task ${linked.id}`}
            onClick={() => openTask(linked.id)}
         />
      ) : (
         <span className="px-1.5 text-muted-foreground">Task {linked.id}</span>
      );
   return (
      <>
         <Action
            icon={ListPlus}
            label={busy ? "Importing…" : "Import as task"}
            disabled={busy}
            onClick={() => {
               setBusy(true);
               setError(null);
               tasks
                  .createTask(issueToNewTask(issue))
                  .then((t) => openTask?.(t.id))
                  .catch((e) => setError(errText(e)))
                  .finally(() => setBusy(false));
            }}
         />
         {error && <span className="basis-full px-1.5 text-destructive select-text">{error}</span>}
      </>
   );
}

/** A small muted button of the popover's action row. Mouse down keeps focus where it is (the prompt caret). */
function Action({
   icon: Icon,
   label,
   onClick,
   disabled,
}: {
   icon: typeof Copy;
   label: string;
   onClick: () => void;
   disabled?: boolean;
}) {
   return (
      <button
         type="button"
         disabled={disabled}
         className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground disabled:opacity-60"
         onMouseDown={(e) => e.preventDefault()}
         onClick={onClick}
      >
         <Icon className="size-3.5" aria-hidden />
         {label}
      </button>
   );
}

function CopyAction({ text }: { text: string }) {
   const [copied, copy] = useCopied();
   return (
      <Action
         icon={copied ? Check : Copy}
         label={copied ? "Copied" : "Copy link"}
         onClick={() => void copy(text)}
      />
   );
}
