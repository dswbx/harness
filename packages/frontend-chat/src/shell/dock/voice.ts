import type { VoiceTarget } from "@harness/api";
import {
   type ActionInput,
   recordingActions,
   shortText,
   useActionSource,
   useHotwords,
} from "@harness/frontend-kit/voice";
import { useEffect, useRef } from "react";
import { messageSource, recordChat } from "../../lib/voice";
import { type Layout, ZONE_LABEL, ZONES, zoneOf } from "./model";

/** The panels the user opened, closed, moved, expanded or restored between two layouts (voice actions). */
export function layoutActions(
   before: Layout,
   after: Layout,
   labelOf: (id: string) => string,
): ActionInput[] {
   const target = (id: string): VoiceTarget => ({ id, label: labelOf(id), type: "panel" });
   const name = (id: string) => `panel "${shortText(labelOf(id))}"`;
   const open = (l: Layout) => new Set(ZONES.flatMap((z) => l.open[z] ?? []));
   const was = open(before);
   const now = open(after);
   const out: ActionInput[] = [];
   for (const id of now) if (!was.has(id)) out.push({ kind: "panel.open", target: target(id) });
   for (const id of was)
      if (!now.has(id))
         out.push({ kind: "panel.close", target: target(id), text: `closed ${name(id)}` });
   for (const id of now) {
      const from = zoneOf(before, id);
      const to = zoneOf(after, id);
      if (from && to && from !== to)
         out.push({
            kind: "panel.move",
            target: target(id),
            detail: { from, to },
            text: `moved ${name(id)} to ${ZONE_LABEL[to].toLowerCase()}`,
         });
   }
   if (after.expanded !== before.expanded) {
      if (after.expanded)
         out.push({
            kind: "panel.expand",
            target: target(after.expanded),
            text: `expanded ${name(after.expanded)}`,
         });
      else if (before.expanded && now.has(before.expanded))
         out.push({
            kind: "panel.restore",
            target: target(before.expanded),
            text: `restored ${name(before.expanded)} to its size`,
         });
   }
   return out;
}

/**
 * The chat window's voice sources (ADR 0044): panel changes in the layout, clicks and text selections in
 * messages, and the panels' names as hotwords.
 */
export function useVoiceSources(lay: Layout, panels: readonly { id: string; label: string }[]) {
   const list = useRef(panels);
   list.current = panels;
   const prev = useRef(lay);
   useEffect(() => {
      const before = prev.current;
      prev.current = lay;
      if (before === lay || !recordingActions("chat")) return;
      const labelOf = (id: string) => list.current.find((p) => p.id === id)?.label ?? id;
      for (const a of layoutActions(before, lay, labelOf)) recordChat(a);
   }, [lay]);
   useHotwords("chat", () => ({
      labels: list.current.map((p) => ({ id: p.id, label: p.label })),
   }));
   useActionSource("chat", messageSource);
}
