import {
   formatAge,
   formatDateTime,
   type PrEntry,
   type PrInfo,
   type PrRefKey,
   repoName,
} from "@harness/api";
import { cn, ScrollArea, Tooltip } from "@harness/ui";
import { Book } from "lucide-react";
import {
   type ReactNode,
   useEffect,
   useLayoutEffect,
   useMemo,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import { type IssueMenu, IssueMenuRow } from "../issueRefs/issueMenu";
import { useNow } from "../lib/time";
import {
   exactNumber,
   type PrMenuRow,
   type PrMenuState,
   prMenuHeader,
   prMenuRows,
   prMenuState,
   searchQuery,
} from "../prRefs/prMenu";
import type { PrRefs } from "../prRefs/prRefs";
import { prStateVisual } from "../prRefs/prState";
import type { MenuSide } from "./ConfigBar";

/**
 * A popup above the prompt box, out of the flow (the slash and `#` menus): a listbox that scrolls past `maxHeight`, with
 * an optional header and footer that stay put. `side="bottom"` opens it below the box, unless the window has more room
 * above (checked once, when it opens).
 */
export function PromptMenu({
   label,
   className,
   maxHeight = "max-h-72",
   side = "top",
   header,
   footer,
   children,
}: {
   label: string;
   /** Width. */
   className: string;
   maxHeight?: string;
   side?: MenuSide;
   header?: ReactNode;
   footer?: ReactNode;
   children: ReactNode;
}) {
   const ref = useRef<HTMLDivElement>(null);
   const [below, setBelow] = useState(side === "bottom");
   // biome-ignore lint/correctness/useExhaustiveDependencies: once per open; the window grows for the menu after this.
   useLayoutEffect(() => {
      const box = ref.current?.parentElement?.getBoundingClientRect();
      if (side === "bottom" && box) setBelow(window.innerHeight - box.bottom >= box.top);
   }, []);
   return (
      // Radix sets an inline `position: relative` on the ScrollArea root, so the wrapper takes the popup out of the flow.
      // Below: past the wrapper's `pb-3.5`, 4px under the box.
      <div
         ref={ref}
         className={cn(
            "absolute left-6 max-w-[calc(100%-3rem)]",
            below ? "top-full -mt-2.5" : "bottom-full mb-1",
            className,
         )}
      >
         <div className="overflow-hidden rounded-lg border bg-popover shadow-md">
            {header}
            <ScrollArea className={maxHeight} viewportClassName="max-h-[inherit]">
               <div className="p-1" role="listbox" aria-label={label}>
                  {children}
               </div>
            </ScrollArea>
            {footer}
         </div>
      </div>
   );
}

/** How long typing pauses before a `#` search goes out. */
export const PR_SEARCH_DELAY = 150;

export type PrMenu = { state: PrMenuState; rows: PrMenuRow[]; loading: boolean };

const NONE = () => () => {};

/**
 * The `#` menu for `token` (the `#` token at the caret): rows from `searchPrs` (debounced, cached per repo and query) plus
 * an exact lookup for a full number. While a search runs, the last rows of the same repo stay. Null for no popup: no
 * menu for this token, nothing found, or the search failed (no `gh`).
 */
export function usePrMenu(token: string | null, refs: PrRefs | null): PrMenu | null {
   const state = useMemo(
      () => (token && refs ? prMenuState(token, refs.ctx) : null),
      [token, refs],
   );
   const repo = state && state.mode !== "repos" ? state.repo : null;
   const repoId = repo ? repoName(repo).toLowerCase() : null;
   const query = state ? (searchQuery(state) ?? null) : null;
   const number = state ? exactNumber(state) : null;
   const want = repoId === null ? null : `${repoId}\n${query ?? ""}`;
   const [res, setRes] = useState<{ want: string; repoId: string; prs: PrInfo[] | null } | null>(
      null,
   );
   const [exactKey, setExactKey] = useState<PrRefKey | null>(null);

   useEffect(() => {
      if (!refs || !repo || want === null || repoId === null) return;
      // A slower older search must not overwrite the result of a newer one.
      let live = true;
      const done = (prs: PrInfo[] | null) => {
         if (live) setRes({ want, repoId, prs });
      };
      const cached = refs.search.peek(repo, query);
      if (cached) done(cached);
      const key = number ? { repo, number } : null;
      const t = setTimeout(
         () => {
            if (!live) return;
            setExactKey(key);
            if (key) refs.store.request(key);
            if (!cached) refs.search.get(repo, query).then(done, () => done(null));
         },
         cached && !key ? 0 : PR_SEARCH_DELAY,
      );
      return () => {
         live = false;
         clearTimeout(t);
      };
      // `repo`/`query` are covered by `want`, `number` by itself.
      // eslint-disable-next-line react-hooks/exhaustive-deps
   }, [refs, want, number]);

   const store = refs?.store;
   const exactEntry = useSyncExternalStore(
      store?.subscribe ?? NONE,
      () => (store && exactKey ? store.peek(exactKey) : null) as PrEntry | null,
   );

   if (!state || !refs) return null;
   if (state.mode === "repos")
      return { state, rows: prMenuRows(state, [], null, refs.me), loading: false };
   const current = res && res.want === want;
   const exactWanted =
      !!number &&
      !!exactKey &&
      exactKey.number === number &&
      repoName(exactKey.repo).toLowerCase() === repoId;
   const exact = exactWanted && exactEntry?.status === "found" ? exactEntry.pr : null;
   const prs = res && res.repoId === repoId ? res.prs : null;
   const rows = prMenuRows(state, prs ?? [], exact, refs.me);
   const loading = !current || (!!number && (!exactWanted || exactEntry?.status === "loading"));
   const failed = !!current && res.prs === null;
   if (!rows.length && (failed || !loading)) return null;
   return { state, rows, loading };
}

const underline =
   "font-semibold text-foreground underline decoration-foreground/40 underline-offset-[3px]";

/** `text` with the characters at `positions` underlined. */
function Marked({ text, positions }: { text: string; positions: number[] }) {
   const on = new Set(positions);
   const runs: { text: string; on: boolean }[] = [];
   for (let i = 0; i < text.length; i++) {
      const last = runs.at(-1);
      if (last && last.on === on.has(i)) last.text += text[i];
      else runs.push({ text: text[i]!, on: on.has(i) });
   }
   return (
      <>
         {runs.map((r, i) =>
            r.on ? (
               <span key={i} className={underline}>
                  {r.text}
               </span>
            ) : (
               r.text
            ),
         )}
      </>
   );
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

/** A row of the `#` menu. Mouse down keeps the caret in the editor: the pick replaces the token at it. */
function MenuOption({
   selected,
   onSelect,
   onPick,
   children,
}: {
   selected: boolean;
   onSelect(): void;
   onPick(): void;
   children: ReactNode;
}) {
   return (
      <button
         type="button"
         ref={selected ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
         role="option"
         aria-selected={selected}
         className={cn(
            "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm",
            selected && "bg-foreground/8",
         )}
         onMouseDown={(e) => e.preventDefault()}
         onMouseMove={() => !selected && onSelect()}
         onClick={onPick}
      >
         {children}
      </button>
   );
}

/** A section's header line: what it lists and why these rows. */
function MenuHead({ title, note, inList }: { title: string; note: string; inList?: boolean }) {
   return (
      <div
         className={cn(
            "flex items-center gap-2 text-xs text-muted-foreground",
            inList ? "px-2 pb-1 pt-1.5" : "px-3 pb-1 pt-2",
         )}
         aria-hidden={inList || undefined}
      >
         <span className="min-w-0 truncate">{title}</span>
         <span className="ml-auto shrink-0">{note}</span>
      </div>
   );
}

const Searching = () => <div className="px-2 py-1.5 text-sm text-muted-foreground">Searching…</div>;

/**
 * The `#` menu: a "Linear issues" section (`issues`, when Linear is connected) above the PR section (`pr`: repo + why
 * these rows, PR or repo rows), then key hints. Rows are numbered across both sections, issues first. With PRs only,
 * their header stays above the list.
 */
export function HashMenuPopup({
   issues,
   pr,
   refs,
   sel,
   side,
   onSelect,
   onPick,
}: {
   issues: IssueMenu | null;
   pr: PrMenu | null;
   refs: PrRefs | null;
   sel: number;
   side?: MenuSide;
   onSelect(i: number): void;
   onPick(i: number): void;
}) {
   const now = useNow();
   const head = pr && refs ? prMenuHeader(pr.state, refs.ctx) : null;
   const n = issues?.issues.length ?? 0;
   const prRow = pr?.rows[sel - n];
   const prRows = pr && (
      <>
         {pr.rows.length === 0 && <Searching />}
         {pr.rows.map((row, j) => (
            <MenuOption
               key={row.kind === "pr" ? row.pr.number : repoName(row.hit.repo.repo)}
               selected={n + j === sel}
               onSelect={() => onSelect(n + j)}
               onPick={() => onPick(n + j)}
            >
               {row.kind === "pr" ? <PrRow row={row} now={now} /> : <RepoRow row={row} now={now} />}
            </MenuOption>
         ))}
      </>
   );
   return (
      <PromptMenu
         label={issues ? "Linear issues and pull requests" : "Pull requests"}
         className="w-[440px]"
         side={side}
         maxHeight={issues ? "max-h-[17rem]" : "max-h-[12.5rem]"}
         header={!issues && head ? <MenuHead title={head.title} note={head.note} /> : undefined}
         footer={
            <div className="flex gap-3 border-t px-3 py-1.5 text-[11px] text-muted-foreground">
               <span>↑↓ select</span>
               <span>⏎ insert</span>
               <span>{prRow?.kind === "repo" ? "tab pick repo" : "tab complete"}</span>
               <span>esc close</span>
            </div>
         }
      >
         {issues ? (
            <>
               <div role="group" aria-label="Linear issues">
                  <MenuHead
                     inList
                     title="Linear issues"
                     note={issues.query ? "search" : "assigned to you · open"}
                  />
                  {n === 0 && <Searching />}
                  {issues.issues.map((issue, i) => (
                     <MenuOption
                        key={issue.identifier}
                        selected={i === sel}
                        onSelect={() => onSelect(i)}
                        onPick={() => onPick(i)}
                     >
                        <IssueMenuRow issue={issue} />
                     </MenuOption>
                  ))}
               </div>
               {pr && head && (
                  <div role="group" aria-label="Pull requests" className="mt-1 border-t pt-0.5">
                     <MenuHead inList title={`Pull requests · ${head.title}`} note={head.note} />
                     {prRows}
                  </div>
               )}
            </>
         ) : (
            prRows
         )}
      </PromptMenu>
   );
}

function PrRow({
   row: { pr, hit },
   now,
}: {
   row: Extract<PrMenuRow, { kind: "pr" }>;
   now: number;
}) {
   const v = prStateVisual(pr.state, pr.checks);
   return (
      <>
         <v.Icon className={cn("size-4 shrink-0", v.fg)} aria-label={v.label} />
         <span className="shrink-0 font-mono text-[13px]">#{pr.number}</span>
         <span className="min-w-0 truncate">
            {hit ? <Marked text={pr.title} positions={range(hit[0], hit[1])} /> : pr.title}
         </span>
         <Tooltip content={formatDateTime(Date.parse(pr.updated_at))}>
            <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">
               {formatAge(Date.parse(pr.updated_at), now)}
            </span>
         </Tooltip>
      </>
   );
}

function RepoRow({
   row: { hit },
   now,
}: {
   row: Extract<PrMenuRow, { kind: "repo" }>;
   now: number;
}) {
   const k = hit.repo;
   return (
      <>
         <Book className="size-4 shrink-0 text-muted-foreground" aria-hidden />
         <span className="min-w-0 truncate">
            <Marked text={repoName(k.repo)} positions={hit.positions} />
         </span>
         <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">
            {k.sessions} {k.sessions === 1 ? "session" : "sessions"}
            {k.last_ms ? ` · ${formatAge(k.last_ms, now)}` : ""}
         </span>
      </>
   );
}
