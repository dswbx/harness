import type { Reveal, SessionSummary } from "@harness/api";
import type { LucideIcon } from "lucide-react";

/** What the input asks for: everything, or one scope picked by a prefix (`>` `@` `#` `/`). */
export type Scope = "all" | "commands" | "sessions" | "panels" | "messages";

/** A Command the overlay runs (`commands.ts`). `id` is stored in the recent list: never rename one. */
export type OverlayCommand = {
   id: string;
   title: string;
   icon: LucideIcon;
   /** More words it matches. */
   keywords?: string[];
   /** Shown on the right, e.g. "⌘,". */
   shortcut?: string;
   run: () => void;
};

/** The kind of a search hit (ADR 0037). */
export type HitKind =
   | "session"
   | "user_message"
   | "agent_message"
   | "panel"
   | "shared_artifact"
   | "task"
   | "terminal"
   | "app";

/**
 * One search hit, as the overlay shows and opens it. The search step maps the core's `SearchHit` to this.
 * `path`: a panel file; for `shared_artifact` the artifact id, for `task` the task id. `panel`: the panel id
 * that shows the hit (a Terminal or App hit).
 */
export type OverlayHit = {
   kind: HitKind;
   sessionId: string | null;
   threadId: string | null;
   seq: number | null;
   path: string | null;
   panel: string | null;
   title: string;
   snippet: string;
   /** `[start, end)` UTF-16 offsets of the matched words in `title` and `snippet`. */
   titleRanges: readonly (readonly [number, number])[];
   snippetRanges: readonly (readonly [number, number])[];
   tsMs: number;
   match: "title" | "body" | "live" | "semantic";
   moreInSession: number;
};

/** What a row shows and opens. `key` is unique in the list (cmdk's value). */
export type OverlayItem =
   | { kind: "session"; key: string; session: SessionSummary; match?: string }
   | { kind: "panel"; key: string; sessionId: string; panelId: string; title: string }
   | { kind: "command"; key: string; command: OverlayCommand }
   | { kind: "hit"; key: string; hit: OverlayHit };

export type GroupId = "needs" | "running" | "recent" | "sessions" | "hits" | "panels" | "commands";

export type OverlayGroup = { id: GroupId; heading: string; items: OverlayItem[] };

/** A `Reveal` without its `nonce` (the Shell adds one per open). */
export type RevealTarget = Omit<Reveal, "nonce">;
