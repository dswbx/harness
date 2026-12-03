import type { OverlayHit, OverlayItem, RevealTarget } from "./types";

/** The key held with Enter (or a click): none, ⌘ or ⌥. */
export type Modifier = "none" | "meta" | "alt";

/** What opening a row does; the Shell carries it out. */
export type OverlayAction =
   /** Show the Session in the main pane, then go to `reveal` in it. */
   | { type: "select"; sessionId: string; reveal?: RevealTarget }
   /** The Session in a View window of its own. */
   | { type: "window"; sessionId: string }
   | { type: "shared"; id: string }
   | { type: "tasks"; id: string | null }
   | { type: "command"; id: string }
   | { type: "none" };

export const modifierOf = (e: {
   metaKey: boolean;
   ctrlKey?: boolean;
   altKey: boolean;
}): Modifier => (e.metaKey || e.ctrlKey ? "meta" : e.altKey ? "alt" : "none");

/** Where a hit is inside its Session (Enter). */
function revealOf(hit: OverlayHit): RevealTarget | undefined {
   switch (hit.kind) {
      case "user_message":
      case "agent_message":
         return hit.seq !== null ? { threadId: hit.threadId, seq: hit.seq } : undefined;
      case "panel":
         return hit.path ? { path: hit.path } : undefined;
      case "terminal":
      case "app":
         return hit.panel ? { panel: hit.panel } : undefined;
      default:
         return undefined;
   }
}

/** The panel a hit is in (⌥Enter): its panel or file, a Side Thread's Side Chats; else where Enter goes. */
function panelOf(hit: OverlayHit): RevealTarget | undefined {
   if (hit.panel) return { panel: hit.panel };
   if (hit.path) return { path: hit.path };
   if (hit.threadId && (hit.kind === "user_message" || hit.kind === "agent_message"))
      return { threadId: hit.threadId };
   return revealOf(hit);
}

/**
 * What a row does when opened with `mod` (ADR 0036). Enter shows it in the main pane (a message scrolled to
 * and outlined), ⌘Enter opens its Session in a View window, ⌥Enter opens the panel it is in. A Command runs
 * with any key; a Shared Artifact or a task opens in its own view.
 */
export function openHit(item: OverlayItem, mod: Modifier): OverlayAction {
   switch (item.kind) {
      case "command":
         return { type: "command", id: item.command.id };
      case "session":
         return mod === "meta"
            ? { type: "window", sessionId: item.session.id }
            : { type: "select", sessionId: item.session.id };
      case "panel":
         return mod === "meta"
            ? { type: "window", sessionId: item.sessionId }
            : { type: "select", sessionId: item.sessionId, reveal: { panel: item.panelId } };
      case "hit": {
         const { hit } = item;
         if (hit.kind === "shared_artifact")
            return hit.path ? { type: "shared", id: hit.path } : { type: "none" };
         if (hit.kind === "task") return { type: "tasks", id: hit.path };
         if (!hit.sessionId) return { type: "none" };
         if (mod === "meta") return { type: "window", sessionId: hit.sessionId };
         const reveal = mod === "alt" ? panelOf(hit) : revealOf(hit);
         return reveal
            ? { type: "select", sessionId: hit.sessionId, reveal }
            : { type: "select", sessionId: hit.sessionId };
      }
   }
}
