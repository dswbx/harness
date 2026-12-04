import type { HarnessClient, SemanticState } from "@harness/api";
import { type LucideIcon, Search, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";

/**
 * How the overlay searches. `words`: full text only; `smart`: full text and by meaning (semantic search, v2).
 * Ask (v3) slots in after Smart, with the primary background.
 */
export type SearchMode = "words" | "smart";

export const MODES: Record<SearchMode, { label: string; icon: LucideIcon; className: string }> = {
   words: { label: "Full text", icon: Search, className: "text-muted-foreground" },
   smart: { label: "Smart", icon: Sparkles, className: "bg-accent text-foreground" },
};

/** All modes in Tab order. */
const ORDER: readonly SearchMode[] = ["words", "smart"];

/** The modes Tab cycles through: full text only while semantic search is off (or not known yet). */
export const modesFor = (semantic: SemanticState | null): readonly SearchMode[] =>
   semantic && semantic.type !== "Off" ? ORDER : ["words"];

/** The mode the overlay opens in: Smart when it is there. */
export const defaultMode = (modes: readonly SearchMode[]): SearchMode =>
   modes.includes("smart") ? "smart" : "words";

/** The next (`1`) or previous (`-1`) mode, round the list. */
export function stepMode(modes: readonly SearchMode[], mode: SearchMode, dir: 1 | -1): SearchMode {
   const i = Math.max(0, modes.indexOf(mode));
   return modes[(i + dir + modes.length) % modes.length] ?? mode;
}

/** States that change by themselves: ask again until they end. */
export const semanticBusy = (s: SemanticState | null | undefined): boolean =>
   s?.type === "Downloading" || s?.type === "Loading" || s?.type === "Embedding";

/** While semantic search downloads, loads or embeds, read its state again this often. */
export const SEMANTIC_POLL_MS = 1000;

/** `8000` as `8 000`. */
export const groupDigits = (n: number): string =>
   String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** Whole megabytes. */
export const megabytes = (bytes: number): string => groupDigits(bytes / 1_000_000);

/** `done` of `total` in percent, 0 to 100. */
export const percentOf = (done: number, total: number): number =>
   total > 0 ? Math.min(100, Math.max(0, (done / total) * 100)) : 0;

/**
 * Semantic search's state, read with an empty query (no hits, only states) while `open` and `poll`, every second
 * while it is busy. The overlay turns `poll` off while its own search reports the state.
 */
export function useSemanticState(
   client: Pick<HarnessClient, "search">,
   open: boolean,
   poll = true,
): SemanticState | null {
   const [state, setState] = useState<SemanticState | null>(null);
   useEffect(() => {
      if (!open || !poll) return;
      let live = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const read = () =>
         client.search({ query: "" }).then(
            (r) => {
               if (!live) return;
               const s = r.semantic ?? { type: "Off" };
               setState(s);
               if (semanticBusy(s)) timer = setTimeout(read, SEMANTIC_POLL_MS);
            },
            () => {},
         );
      void read();
      return () => {
         live = false;
         clearTimeout(timer);
      };
   }, [client, open, poll]);
   return state;
}
