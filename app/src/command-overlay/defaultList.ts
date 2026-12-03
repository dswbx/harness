import { baseName, type SessionSummary } from "@harness/api";
import { branchOf } from "../sessions/sessionGroups";
import { fuzzyFilter } from "./fuzzy";
import type { OverlayCommand, OverlayGroup, OverlayHit, OverlayItem, Scope } from "./types";

const RECENT = 8;
const PER_GROUP = 8;

/** Everything the list is built from. */
export type ListSource = {
   sessions: readonly SessionSummary[];
   /** The Session in the main pane, for its panels. */
   current: SessionSummary | null;
   /** The current Session's Frontend's panels (`Frontend.panels`). */
   panels: readonly { id: string; title: string }[];
   commands: readonly OverlayCommand[];
   /** Command ids run last, newest first. */
   recent: readonly string[];
   /** Search hits (the search step fills them; none until then). */
   hits: readonly OverlayHit[];
};

/** Sessions the overlay offers: not archived, not a Quick draft nobody wrote in. */
const offered = (sessions: readonly SessionSummary[]) =>
   sessions.filter((s) => !s.archived && !s.unused);
const newest = (a: SessionSummary, b: SessionSummary) => b.updated_ms - a.updated_ms;

const sessionItem = (s: SessionSummary, match?: string): OverlayItem => ({
   kind: "session",
   key: `session:${s.id}`,
   session: s,
   match,
});
const panelItems = (src: ListSource): OverlayItem[] =>
   src.current
      ? src.panels.map((p) => ({
           kind: "panel",
           key: `panel:${p.id}`,
           sessionId: src.current!.id,
           panelId: p.id,
           title: p.title,
        }))
      : [];
const commandItem = (c: OverlayCommand): OverlayItem => ({
   kind: "command",
   key: `command:${c.id}`,
   command: c,
});
const hitItems = (hits: readonly OverlayHit[]): OverlayItem[] =>
   hits.map((hit, i) => ({ kind: "hit", key: `hit:${i}:${hit.kind}:${hit.sessionId ?? ""}`, hit }));

/** Recent Commands first (in their order), else the full list. */
function recentCommands(src: ListSource): OverlayCommand[] {
   const byId = new Map(src.commands.map((c) => [c.id, c]));
   const recent = src.recent.flatMap((id) => byId.get(id) ?? []);
   return recent.length > 0 ? recent : [...src.commands];
}

/** Drops empty groups. */
const groups = (gs: OverlayGroup[]) => gs.filter((g) => g.items.length > 0);

/**
 * The list with no query (ADR 0036): Sessions that wait for the user first, then running ones, then the most
 * recent; then the current Session's panels and the recent Commands. A prefix alone lists its whole scope.
 */
export function defaultList(src: ListSource, scope: Scope = "all"): OverlayGroup[] {
   const live = offered(src.sessions).sort(newest);
   const needs = live.filter((s) => s.status === "needs_attention");
   const running = live.filter((s) => s.status === "working");
   const rest = live.filter((s) => s.status === "idle");
   const sessionGroups: OverlayGroup[] = [
      { id: "needs", heading: "Needs you", items: needs.map((s) => sessionItem(s)) },
      { id: "running", heading: "Running", items: running.map((s) => sessionItem(s)) },
      {
         id: "recent",
         heading: "Recent",
         items: (scope === "sessions" ? rest : rest.slice(0, RECENT)).map((s) => sessionItem(s)),
      },
   ];
   const panels: OverlayGroup = {
      id: "panels",
      heading: "Panels in this session",
      items: panelItems(src),
   };
   if (scope === "sessions") return groups(sessionGroups);
   if (scope === "panels") return groups([panels]);
   if (scope === "commands")
      return groups([
         { id: "commands", heading: "Commands", items: src.commands.map(commandItem) },
      ]);
   if (scope === "messages") return [];
   return groups([
      ...sessionGroups,
      panels,
      { id: "commands", heading: "Commands", items: recentCommands(src).map(commandItem) },
   ]);
}

const SESSION_FIELDS = ["title", "folder", "branch"] as const;
const sessionTexts = (s: SessionSummary) => [
   s.title,
   s.quick ? "Quick" : baseName(s.folder),
   branchOf(s.workspace) ?? "",
];

/**
 * The list for a query: matching Sessions, the search hits (a seam: empty until the Search Index answers),
 * matching panels of the current Session and matching Commands. A scope keeps only its own group.
 */
export function queryList(src: ListSource, scope: Scope, query: string): OverlayGroup[] {
   if (!query.trim()) return defaultList(src, scope);
   const want = (s: Scope) => scope === "all" || scope === s;
   const sessions = want("sessions")
      ? fuzzyFilter(offered(src.sessions), query, sessionTexts)
           .slice(0, scope === "all" ? PER_GROUP : undefined)
           .map(({ item, field }) => sessionItem(item, SESSION_FIELDS[field]))
      : [];
   const panels = want("panels")
      ? fuzzyFilter(panelItems(src), query, (p) =>
           p.kind === "panel" ? [p.title, p.panelId] : [],
        ).map((r) => r.item)
      : [];
   const commands = want("commands")
      ? fuzzyFilter(src.commands, query, (c) => [c.title, ...(c.keywords ?? [])]).map((r) =>
           commandItem(r.item),
        )
      : [];
   const hits = scope === "all" || scope === "messages" ? hitItems(src.hits) : [];
   return groups([
      { id: "sessions", heading: "Sessions", items: sessions },
      { id: "hits", heading: "Results", items: hits },
      { id: "panels", heading: "Panels in this session", items: panels },
      { id: "commands", heading: "Commands", items: commands },
   ]);
}
