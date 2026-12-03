import type { SessionSummary } from "@harness/api";
import { Plus } from "lucide-react";
import type { OverlayCommand, OverlayHit } from "./types";

/** A made-up Session for the overlay's tests. */
export const session = (id: string, o: Partial<SessionSummary> = {}): SessionSummary => ({
   id,
   title: `Session ${id}`,
   frontend_id: "chat",
   agent_id: "fake-agent",
   folder: `/work/${id}`,
   created_ms: 0,
   updated_ms: 0,
   status: "idle",
   archived: false,
   quick: false,
   unused: false,
   unseen: false,
   title_explicit: false,
   workspace: {
      repo_root: null,
      source_folder: `/work/${id}`,
      worktree_branch: null,
      base_branch: null,
      branch: null,
      pr: null,
      pr_state: null,
      pr_checks: null,
   },
   ...o,
});

export const command = (id: string, title = id): OverlayCommand => ({
   id,
   title,
   icon: Plus,
   run: () => {},
});

export const hit = (o: Partial<OverlayHit> = {}): OverlayHit => ({
   kind: "agent_message",
   sessionId: "s1",
   threadId: "main",
   seq: 42,
   path: null,
   panel: null,
   title: "Made-up title",
   snippet: "binds to port 8787",
   titleRanges: [],
   snippetRanges: [[14, 18]],
   tsMs: 0,
   match: "body",
   moreInSession: 0,
   ...o,
});
