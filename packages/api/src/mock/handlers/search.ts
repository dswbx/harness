import { baseName } from "../../derive/paths";
import { CommandError } from "../../errors";
import type {
   Event,
   IndexState,
   SearchCount,
   SearchFilters,
   SearchHit,
   SearchKind,
   SearchScope,
   SearchSettings,
   SemanticState,
} from "../../generated";
import type { MockTransport } from "../mock";
import type { Handlers } from "./types";

// The core's Search Index (ADR 0037), as a naive scan: every word must appear (any case), hits
// collapse to one per Session and kind, ranges are UTF-16 offsets (JS string indices).

type Doc = {
   kind: SearchKind;
   session_id: string | null;
   thread_id: string | null;
   seq: number | null;
   path: string | null;
   live: SearchHit["live"];
   title: string;
   body: string;
   ts_ms: number;
};

/** Words and `"phrases"`, lowercased. */
export function searchWords(query: string): string[] {
   const out: string[] = [];
   const re = /"([^"]*)"?|([^\s"]+)/g;
   for (const m of query.matchAll(re)) {
      const w = (m[1] ?? m[2] ?? "").trim().toLowerCase();
      if (w) out.push(w);
   }
   return out;
}

function ranges(text: string, words: string[]): [number, number][] {
   const lower = text.toLowerCase();
   const found: [number, number][] = [];
   for (const w of words) {
      for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + w.length))
         found.push([i, i + w.length]);
   }
   found.sort((a, b) => a[0] - b[0]);
   const merged: [number, number][] = [];
   for (const r of found) {
      const last = merged.at(-1);
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
   }
   return merged;
}

/** About 120 characters around the first match, with `…` where cut. */
function snippet(body: string, words: string[]): { text: string; ranges: [number, number][] } {
   const flat = body.replace(/\s+/g, " ").trim();
   const lower = flat.toLowerCase();
   const first = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0), flat.length);
   const start = first > 40 ? first - 40 : 0;
   const end = Math.min(flat.length, start + 120);
   const text = `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
   return { text, ranges: ranges(text, words) };
}

/** Message documents of a log: user prompts, and runs of a Thread's own agent text. */
function messageDocs(sessionId: string, log: Event[]): Doc[] {
   const docs: Doc[] = [];
   const open = new Map<string, Doc>();
   for (const e of log) {
      const t = e.thread_id ?? "";
      const k = e.kind;
      if (k.type === "TurnStarted") {
         open.delete(t);
         docs.push({
            kind: "user_message",
            session_id: sessionId,
            thread_id: e.thread_id,
            seq: e.seq,
            path: null,
            live: null,
            title: "",
            body: k.text,
            ts_ms: e.ts_ms,
         });
      } else if (k.type === "AgentMessageChunk" && !k.parent_tool_call_id) {
         const run = open.get(t);
         if (run) run.body += k.text;
         else {
            const d: Doc = {
               kind: "agent_message",
               session_id: sessionId,
               thread_id: e.thread_id,
               seq: e.seq,
               path: null,
               live: null,
               title: "",
               body: k.text,
               ts_ms: e.ts_ms,
            };
            open.set(t, d);
            docs.push(d);
         }
      } else if (
         (k.type === "AgentThoughtChunk" && !k.parent_tool_call_id) ||
         (k.type === "ToolCall" && !k.parent_tool_call_id) ||
         k.type === "TurnEnded" ||
         k.type === "PermissionRequested" ||
         k.type === "AgentNotice" ||
         k.type === "Error"
      ) {
         open.delete(t);
      }
   }
   return docs;
}

function docs(mock: MockTransport): Doc[] {
   const out: Doc[] = [];
   for (const s of mock.sessions) {
      out.push({
         kind: "session",
         session_id: s.id,
         thread_id: null,
         seq: null,
         path: null,
         live: null,
         title: s.title,
         body: [baseName(s.folder), s.workspace.branch ?? "", s.agent_id].filter(Boolean).join(" "),
         ts_ms: s.updated_ms,
      });
      out.push(...messageDocs(s.id, mock.logs.get(s.id) ?? []));
      for (const [name, content] of mock.panelFiles.get(s.id) ?? []) {
         const body = name.endsWith(".html") ? content.replace(/<[^>]*>/g, " ") : content;
         out.push({
            kind: "panel",
            session_id: s.id,
            thread_id: null,
            seq: null,
            path: name,
            live: null,
            title: name,
            body,
            ts_ms: mock.panelMtimes.get(`${s.id}/${name}`) ?? s.updated_ms,
         });
      }
   }
   for (const a of mock.shared.values())
      out.push({
         kind: "shared_artifact",
         session_id: null,
         thread_id: null,
         seq: null,
         path: a.meta.id,
         live: null,
         title: a.meta.title,
         body: a.content,
         ts_ms: a.meta.updated_ms,
      });
   for (const t of mock.tasks.values())
      out.push({
         kind: "task",
         session_id: null,
         thread_id: null,
         seq: null,
         path: t.id,
         live: null,
         title: t.title,
         body: t.body,
         ts_ms: t.updated_ms,
      });
   return out;
}

const SCOPE_KINDS: Record<SearchScope, SearchKind[]> = {
   sessions: ["session"],
   messages: ["user_message", "agent_message"],
   panels: ["panel"],
   shared_artifacts: ["shared_artifact"],
   tasks: ["task"],
   live: ["terminal", "app_log"],
};

/** Live hits: lines of the mock's Terminal text that hold every word, with 2 lines around. */
function liveHits(mock: MockTransport, words: string[]): SearchHit[] {
   const hits: SearchHit[] = [];
   for (const [key, text] of mock.terminalText) {
      const [sessionId, id] = key.split(":");
      const lines = text.split("\n");
      lines.forEach((line, i) => {
         const lower = line.toLowerCase();
         if (!words.every((w) => lower.includes(w))) return;
         const before = lines.slice(Math.max(0, i - 2), i);
         const after = lines.slice(i + 1, i + 3);
         const prefix = before.map((l) => `${l}\n`).join("");
         const snippetText = [...before, line, ...after].join("\n");
         hits.push({
            kind: "terminal",
            session_id: sessionId ?? null,
            thread_id: null,
            seq: null,
            path: null,
            live: { type: "Terminal", terminal_id: Number(id) },
            title: `Terminal ${id}`,
            snippet: snippetText,
            title_ranges: [],
            snippet_ranges: ranges(line, words).map(([s, e]) => [
               s + prefix.length,
               e + prefix.length,
            ]),
            ts_ms: Date.now(),
            match: "live",
            more_in_session: 0,
         });
      });
   }
   return hits;
}

/** The mock's walk after semantic search is turned on: download, load, embed (ms each). */
export const SEMANTIC_WALK = { download: 4000, load: 1000, embed: 6000 } as const;
const MODEL_BYTES = 140_000_000;

/** Whether the `search` app setting turns semantic search on. */
export function semanticOn(mock: MockTransport): boolean {
   return (mock.appSettings.search as SearchSettings | null | undefined)?.semantic === true;
}

/**
 * Semantic search's state: Off unless the setting is on; a state `?semantic=` forces; else the walk
 * from when it was turned on (Downloading, Loading, Embedding, then Ready).
 */
export function semanticState(mock: MockTransport, now = Date.now()): SemanticState {
   if (!semanticOn(mock)) return { type: "Off" };
   if (mock.semanticForced) return mock.semanticForced;
   if (mock.semanticSince === null) return { type: "Ready" };
   const { download, load, embed } = SEMANTIC_WALK;
   const t = now - mock.semanticSince;
   if (t < download)
      return {
         type: "Downloading",
         done: Math.round((MODEL_BYTES * t) / download),
         total: MODEL_BYTES,
      };
   if (t < download + load) return { type: "Loading" };
   const total = docs(mock).length;
   if (t < download + load + embed)
      return {
         type: "Embedding",
         done: Math.round((total * (t - download - load)) / embed),
         total,
      };
   return { type: "Ready" };
}

function indexState(mock: MockTransport): IndexState {
   if (mock.searchIndexing <= 0) return { type: "Ready" };
   mock.searchIndexing--;
   return { type: "Indexing", done: 3, total: 8 };
}

/** Semantic hits at most (the core's vector top 50 merges with full text; the mock keeps it short). */
const SEMANTIC_MAX = 10;

/** What the mock's `Search` answers (exported for tests). */
export function mockSearch(
   mock: MockTransport,
   query: string,
   scopes: SearchScope[] = [],
   filters: SearchFilters = {},
   limit: number | null = null,
   semantic = false,
): { hits: SearchHit[]; counts: SearchCount[]; index: IndexState; semantic: SemanticState } {
   const index = indexState(mock);
   const sem = semanticState(mock);
   const words = searchWords(query);
   if (words.length === 0) return { hits: [], counts: [], index, semantic: sem };
   const kinds = new Set<SearchKind>(
      (scopes.length ? scopes : (Object.keys(SCOPE_KINDS) as SearchScope[])).flatMap(
         (s) => SCOPE_KINDS[s],
      ),
   );
   const sessions = new Map(mock.sessions.map((s) => [s.id, s]));
   const keep = (sid: string | null) => {
      if (sid === null) return filters.session_id == null && filters.folder == null;
      const s = sessions.get(sid);
      if (!s) return false;
      if (filters.session_id != null && filters.session_id !== sid) return false;
      if (filters.folder != null && filters.folder !== s.folder) return false;
      return !s.archived || filters.include_archived === true;
   };
   const candidates = docs(mock).filter((d) => kinds.has(d.kind) && keep(d.session_id));
   const textOf = (d: Doc) => `${d.title}\n${d.body}`.toLowerCase();
   const matched = candidates.filter((d) => words.every((w) => textOf(d).includes(w)));
   const inTitle = (d: Doc) => {
      const t = d.title.toLowerCase();
      return words.some((w) => t.includes(w));
   };
   matched.sort((a, b) => Number(inTitle(b)) - Number(inTitle(a)) || b.ts_ms - a.ts_ms);

   const counts = new Map<SearchKind, number>();
   for (const d of matched) counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1);

   const collapse = filters.session_id == null;
   const groups = new Map<string, SearchHit>();
   const toHits = (list: Doc[], byMeaning: boolean): SearchHit[] => {
      const out: SearchHit[] = [];
      for (const d of list) {
         const key = collapse && d.session_id !== null ? `${d.session_id}\n${d.kind}` : null;
         const seen = key !== null ? groups.get(key) : undefined;
         if (seen) {
            seen.more_in_session++;
            continue;
         }
         const message = d.kind === "user_message" || d.kind === "agent_message";
         const title = message ? (sessions.get(d.session_id ?? "")?.title ?? "") : d.title;
         // Found by meaning: no word is marked.
         const titleRanges = message || byMeaning ? [] : ranges(title, words);
         const s = snippet(d.body, words);
         const hit: SearchHit = {
            kind: d.kind,
            session_id: d.session_id,
            thread_id: d.thread_id,
            seq: d.seq,
            path: d.path,
            live: null,
            title,
            snippet: s.text,
            title_ranges: titleRanges,
            snippet_ranges: byMeaning ? [] : s.ranges,
            ts_ms: d.ts_ms,
            match: byMeaning ? "semantic" : titleRanges.length ? "title" : "body",
            more_in_session: 0,
         };
         if (key !== null) groups.set(key, hit);
         out.push(hit);
      }
      return out;
   };
   const cut = toHits(matched, false).slice(0, Math.min(Math.max(limit ?? 40, 1), 200));
   // Smart mode: "by meaning" stands in as any word but not all, after the full-text hits.
   if (semantic && (sem.type === "Ready" || sem.type === "Embedding")) {
      const near = candidates
         .filter((d) => {
            const t = textOf(d);
            return words.some((w) => t.includes(w)) && !words.every((w) => t.includes(w));
         })
         .sort((a, b) => b.ts_ms - a.ts_ms);
      cut.push(...toHits(near, true).slice(0, SEMANTIC_MAX));
   }
   if (kinds.has("terminal")) cut.push(...liveHits(mock, words).filter((h) => keep(h.session_id)));
   return {
      hits: cut,
      counts: [...counts].map(([kind, count]) => ({ kind, count })),
      index,
      semantic: sem,
   };
}

export const searchHandlers = {
   Search: (mock, cmd) => ({
      type: "SearchResults",
      ...mockSearch(
         mock,
         cmd.query,
         cmd.scopes ?? [],
         cmd.filters ?? {},
         cmd.limit ?? null,
         cmd.semantic ?? false,
      ),
   }),
   RebuildSearchIndex: (mock) => {
      mock.searchIndexing = 2;
      return { type: "Ok" };
   },
   RemoveSemanticDownloads: (mock) => {
      if (semanticOn(mock))
         throw new CommandError(
            "conflict",
            "Turn semantic search off before removing its downloads.",
         );
      return { type: "Ok" };
   },
} satisfies Partial<Handlers>;
