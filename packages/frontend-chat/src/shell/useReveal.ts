import type { Reveal } from "@harness/api";
import { useEffect, useRef } from "react";
import type { Artifact } from "../features/artifacts/artifacts";
import { type DockedPanels, panelIdOf, useOpenAsPanel } from "../features/renderUi/dockedPanels";
import { flash } from "../lib/flash";
import type { PanelRef } from "../panels/contract";

const SEQ_ID = /^e(\d+)$/;

/**
 * The row that holds Event `seq`: the last row whose id is `e<n>` with `n <= seq` (a message's row is keyed
 * by its first Event, its later chunks fold into it). Null when every row is newer.
 */
export function rowOfSeq(rowIds: readonly string[], seq: number): string | null {
   let best: string | null = null;
   let bestSeq = -1;
   for (const id of rowIds) {
      const m = SEQ_ID.exec(id);
      if (!m) continue;
      const n = Number(m[1]);
      if (n <= seq && n > bestSeq) {
         best = id;
         bestSeq = n;
      }
   }
   return best;
}

/**
 * The artifact whose panel shows file `path` (`panels/<file>` or the bare file name), else null. The latest
 * docked one wins (no second panel for the same file), else the latest one: the caller docks it.
 */
export function artifactOfPath<A extends { file?: string }>(
   artifacts: readonly A[],
   path: string,
   isDocked: (a: A) => boolean = () => false,
): A | null {
   const file = path.replace(/^panels\//, "");
   const all = artifacts.filter((a) => a.file === file || a.file === path);
   const docked = all.filter(isDocked);
   return docked.at(-1) ?? all.at(-1) ?? null;
}

/**
 * Opens what shows file `path`: the panel whose source it is (docked first when the user closed it or it
 * is inline), else the Files panel at it (a project file).
 */
export function useOpenPath(
   artifacts: readonly Artifact[],
   docked: { value: DockedPanels; update: (f: (d: DockedPanels) => DockedPanels) => void },
   open: (ref: PanelRef<void>) => void,
   openFile: (path: string) => void,
) {
   const openAsPanel = useOpenAsPanel(docked, open);
   return (path: string) => {
      const a = artifactOfPath(
         artifacts,
         path,
         (x) => panelIdOf({ ...x, ts: x.panelTs ?? x.ts }, docked.value) !== null,
      );
      if (a) openAsPanel(a);
      else openFile(path);
   };
}

export type RevealTargets = {
   /**
    * The Session Log is folded whole: the rows hold every `seq` up to now. Before that a `seq` waits: the fold
    * may not have reached it yet (a cached fold, or pages still loading).
    */
   ready: boolean;
   mainThreadId: string | null;
   /** Main Thread row ids, in order. */
   mainRows: readonly string[];
   /** A Side Thread's row ids (item ids), for the row to outline there. */
   sideRows: (threadId: string) => readonly string[];
   jumpToRow: (rowId: string, pick: (row: Element) => Element | null | undefined) => void;
   openSideThread: (threadId: string) => void;
   openPanel: (id: string) => void;
   /** The panel that shows a file: the panel whose source it is (docked first), else the Files panel at it. */
   openPath: (path: string) => void;
};

/** Outlines a rendered row once it shows (a Side Thread's list mounts after its panel opens). */
function flashWhenShown(rowId: string) {
   let tries = 0;
   const find = () => {
      const row = document.querySelector(`[data-key="${CSS.escape(rowId)}"]`);
      if (row) {
         row.scrollIntoView({ block: "center" });
         flash(row);
      } else if (tries++ < 60) requestAnimationFrame(find);
   };
   requestAnimationFrame(find);
}

/**
 * Acts on the host's `reveal` each time its `nonce` changes (ADR 0037): a panel, a file, or a message by `seq`
 * (Main Thread: scrolled to and outlined; Side Thread: Side Chats opens it first). A `seq` waits until the log
 * is folded whole, so a message older or newer than what is shown is in the rows when it jumps.
 */
export function useReveal(reveal: Reveal | undefined, t: RevealTargets) {
   const done = useRef<number | null>(null);
   const targets = useRef(t);
   targets.current = t;
   const { ready, mainRows } = t;
   useEffect(() => {
      if (!reveal || done.current === reveal.nonce) return;
      const t = targets.current;
      if (reveal.seq === undefined && reveal.panel) {
         done.current = reveal.nonce;
         t.openPanel(reveal.panel);
         return;
      }
      // A file, a Thread or a `seq`: known once the log is folded whole (a file's panel is in its artifacts).
      if (!ready) return;
      if (reveal.seq === undefined && reveal.path) {
         done.current = reveal.nonce;
         t.openPath(reveal.path);
         return;
      }
      done.current = reveal.nonce;
      const seq = reveal.seq;
      const side = reveal.threadId && reveal.threadId !== t.mainThreadId ? reveal.threadId : null;
      if (side) {
         t.openSideThread(side);
         if (seq === undefined) return;
         const row = rowOfSeq(t.sideRows(side), seq);
         if (row) flashWhenShown(row);
         return;
      }
      const row = seq === undefined ? null : rowOfSeq(mainRows, seq);
      if (row) t.jumpToRow(row, (el) => el);
   }, [reveal, ready, mainRows]);
}
