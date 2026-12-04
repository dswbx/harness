import type { SessionStatus, SessionSummary, WorkspaceInfo } from "@harness/api";
import { baseName } from "@harness/api";

/** Sidebar Session list: search, sort, group and the detail row's labels (pure, see `SessionList.tsx`). */

export type SortBy = "recent" | "created";
export type Display = "condensed" | "detail";
export type GroupBy = "none" | "folder" | "date";
/** Days without activity after which an idle, seen Session hides behind its group's "N hidden" toggle. */
export type HideAfter = "never" | "7" | "14" | "30" | "90";
export type ViewOptions = { sort: SortBy; display: Display; group: GroupBy; hideAfter: HideAfter };

export const DEFAULT_VIEW: ViewOptions = {
   sort: "recent",
   display: "detail",
   group: "folder",
   hideAfter: "14",
};

/** How many view options differ from the defaults (highlights the options button). */
export const viewChanges = (v: ViewOptions) =>
   (Object.keys(DEFAULT_VIEW) as (keyof ViewOptions)[]).filter((k) => v[k] !== DEFAULT_VIEW[k])
      .length;

/** The branch to show: the folder's current branch, else the Worktree's own. */
export const branchOf = (ws: WorkspaceInfo) => ws.branch ?? ws.worktree_branch;

/** `q` lowercased and trimmed; matches title, folder name, branch and "#<pr>". */
export function sessionMatches(s: SessionSummary, q: string): boolean {
   if (!q) return true;
   const ws = s.workspace;
   return [
      s.title,
      s.quick ? "quick" : baseName(s.folder),
      branchOf(ws) ?? "",
      ws.pr != null ? `#${ws.pr}` : "",
   ].some((t) => t.toLowerCase().includes(q));
}

/** `title` split around the first case-insensitive match of `q`, or null without one. */
export function highlight(title: string, q: string): [string, string, string] | null {
   const i = q ? title.toLowerCase().indexOf(q) : -1;
   return i < 0
      ? null
      : [title.slice(0, i), title.slice(i, i + q.length), title.slice(i + q.length)];
}

/**
 * Without Quick Sessions nobody has written in yet (e.g. the Quick overlay's draft, ADR 0022),
 * except `selected`: this window started it and shows it.
 */
export const hideUnusedQuick = (list: SessionSummary[], selected: string | null) =>
   list.filter((s) => !s.unused || s.id === selected);

/** Sub Sessions by their parent's id. */
export type Children = Map<string, SessionSummary[]>;
export type Nested = { roots: SessionSummary[]; children: Children };

/**
 * Sub Sessions under their parent. A Sub Session whose parent is not in `list` (archived, deleted)
 * is a root. With a search `q`, a root shows when it or one of its children matches; a parent that
 * does not match itself keeps only its matching children.
 */
export function nestSubSessions(list: SessionSummary[], q = ""): Nested {
   const ids = new Set(list.map((s) => s.id));
   const all: Children = new Map();
   const roots: SessionSummary[] = [];
   for (const s of list) {
      const p = s.parent?.session_id;
      if (p && p !== s.id && ids.has(p)) {
         if (!all.has(p)) all.set(p, []);
         all.get(p)!.push(s);
      } else roots.push(s);
   }
   if (!q) return { roots, children: all };
   const children: Children = new Map();
   const shown = roots.filter((r) => {
      const kids = all.get(r.id) ?? [];
      const own = sessionMatches(r, q);
      const hits = own ? kids : kids.filter((k) => sessionMatches(k, q));
      if (hits.length) children.set(r.id, hits);
      return own || hits.length > 0;
   });
   return { roots: shown, children };
}

const RANK: Record<SessionStatus, number> = { idle: 0, working: 1, needs_attention: 2 };

/** The status of a parent with its Sub Sessions: needs attention, else working, else idle. */
export const bubbledStatus = (s: SessionSummary, children?: Children): SessionStatus =>
   (children?.get(s.id) ?? []).reduce<SessionStatus>(
      (a, c) => (RANK[c.status] > RANK[a] ? c.status : a),
      s.status,
   );

/** A parent with its Sub Sessions: a Turn ended in one of them that nobody looked at. */
export const bubbledUnseen = (s: SessionSummary, children?: Children): boolean =>
   s.unseen || (children?.get(s.id) ?? []).some((c) => c.unseen);

/** The sort time; a parent's last activity includes its Sub Sessions'. */
const timeOf = (s: SessionSummary, sort: SortBy, children?: Children) =>
   sort === "recent"
      ? Math.max(s.updated_ms, ...(children?.get(s.id) ?? []).map((c) => c.updated_ms))
      : s.created_ms;

/** Sessions needing attention (also through a Sub Session) first, order kept otherwise. */
const attentionFirst = (l: SessionSummary[], children?: Children) => {
   const att = (s: SessionSummary) => bubbledStatus(s, children) === "needs_attention";
   return [...l.filter(att), ...l.filter((s) => !att(s))];
};

export type Group = {
   id: string;
   label: string;
   folder?: boolean;
   quick?: boolean;
   sessions: SessionSummary[];
   /** Inactive Sessions behind the group's "N hidden" toggle (see `splitHidden`). */
   hidden?: SessionSummary[];
};

/** All of a group's Sessions, hidden ones included (the header's count). */
export const groupSize = (g: Group) => g.sessions.length + (g.hidden?.length ?? 0);

const DAY = 86_400_000;
const DATE_GROUPS: [id: string, label: string, maxAge: number][] = [
   ["recent", "Recent", 3 * DAY],
   ["week", "This week", 7 * DAY],
   ["month", "This month", 30 * DAY],
   ["older", "Older", Infinity],
];

/**
 * Newest first by the sort field, then grouped. Folder groups keep the user's `folderOrder` (group
 * ids, see `withNewFolders`); folders not in it come first, by their newest Session. Then the Quick
 * group, always last and also when empty (its + starts a Quick Session). Date groups use
 * the sort field's age and skip empty ones. Within each group, Sessions needing attention come
 * first. `none` gives one group with id "all". `list` holds roots only; `children` (from
 * `nestSubSessions`) lends a parent its Sub Sessions' activity and attention.
 */
export function groupSessions(
   list: SessionSummary[],
   v: Pick<ViewOptions, "sort" | "group"> & { folderOrder?: string[] },
   now = Date.now(),
   children?: Children,
): Group[] {
   const sorted = [...list].sort(
      (a, b) => timeOf(b, v.sort, children) - timeOf(a, v.sort, children),
   );
   let groups: Group[];
   if (v.group === "folder") {
      const byName = new Map<string, Group>();
      for (const s of sorted) {
         if (s.quick) continue;
         const name = baseName(s.folder);
         if (!byName.has(name))
            byName.set(name, { id: `folder:${name}`, label: name, folder: true, sessions: [] });
         byName.get(name)!.sessions.push(s);
      }
      const rank = new Map((v.folderOrder ?? []).map((id, i) => [id, i]));
      const folders = [...byName.values()];
      groups = [
         ...folders.filter((g) => !rank.has(g.id)),
         ...folders.filter((g) => rank.has(g.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!),
         { id: "quick", label: "Quick", quick: true, sessions: sorted.filter((s) => s.quick) },
      ];
   } else if (v.group === "date") {
      groups = DATE_GROUPS.map(([id, label]) => ({ id: `date:${id}`, label, sessions: [] }));
      for (const s of sorted)
         groups[
            DATE_GROUPS.findIndex(([, , max]) => now - timeOf(s, v.sort, children) <= max)
         ]!.sessions.push(s);
      groups = groups.filter((g) => g.sessions.length);
   } else {
      groups = [{ id: "all", label: "", sessions: sorted }];
   }
   return groups.map((g) => ({ ...g, sessions: attentionFirst(g.sessions, children) }));
}

/**
 * Hides when idle, seen (also its Sub Sessions) and without activity for `hideAfter` days. `keep`
 * (the selected Session) never hides. Hiding is view only: nothing is archived.
 */
export function isInactive(
   s: SessionSummary,
   hideAfter: HideAfter,
   now: number,
   children?: Children,
   keep?: string | null,
): boolean {
   if (hideAfter === "never" || s.id === keep) return false;
   if (bubbledStatus(s, children) !== "idle" || bubbledUnseen(s, children)) return false;
   if (children?.get(s.id)?.some((c) => c.id === keep)) return false;
   return now - timeOf(s, "recent", children) > Number(hideAfter) * DAY;
}

/** Each group's inactive Sessions moved to its `hidden` list, order kept. */
export function splitHidden(
   groups: Group[],
   hideAfter: HideAfter,
   now: number,
   children?: Children,
   keep?: string | null,
): Group[] {
   if (hideAfter === "never") return groups;
   return groups.map((g) => {
      const out = (s: SessionSummary) => isInactive(s, hideAfter, now, children, keep);
      return { ...g, sessions: g.sessions.filter((s) => !out(s)), hidden: g.sessions.filter(out) };
   });
}

/**
 * The stored folder order with folders it does not know yet put first (newly added go on top).
 * Folders no longer shown keep their place. The same array when nothing is new.
 */
export function withNewFolders(order: string[], groups: Group[]): string[] {
   const known = new Set(order);
   const added = groups.filter((g) => g.folder && !known.has(g.id)).map((g) => g.id);
   return added.length ? [...added, ...order] : order;
}

/**
 * `order` with folder `id` moved right before folder `before` among the `shown` ones (null: after
 * the last shown). Null when that changes nothing.
 */
export function moveFolder(
   order: string[],
   shown: string[],
   id: string,
   before: string | null,
): string[] | null {
   const i = shown.indexOf(id);
   const j = before === null ? shown.length : shown.indexOf(before);
   if (i < 0 || j < 0 || j === i || j === i + 1) return null;
   const rest = order.filter((x) => x !== id);
   // Before the target, or right after the last shown folder (absent ones keep their place).
   const at = before === null ? rest.indexOf(shown.at(-1)!) + 1 : rest.indexOf(before);
   return [...rest.slice(0, at), id, ...rest.slice(at)];
}
