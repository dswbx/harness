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

/** The open panels of a layout. */
const openPanels = (l: Layout) => new Set(ZONES.flatMap((z) => l.open[z] ?? []));

/** A panel closed and another opened within this time (ms) are one switch. */
export const SWITCH_MS = 100;

/**
 * A closed panel and an opened one as one `panel.switch` (`switched panel "Files" → "Side chats"`), at
 * the time of the first of the two. Its target is the opened panel.
 */
export function switchAction(closed: ActionInput, opened: ActionInput): ActionInput {
   const at = [closed.at, opened.at].filter((t) => t !== undefined);
   return {
      kind: "panel.switch",
      ...(opened.target && { target: opened.target }),
      detail: { from: closed.target?.label ?? "", to: opened.target?.label ?? "" },
      ...(at.length > 0 && { at: Math.min(...at) }),
   };
}

/**
 * The panels the user opened, closed, moved, expanded or restored between two layouts (voice actions). A
 * panel closed and one opened in the same change are one switch: same zone first, then in order.
 */
export function layoutActions(
   before: Layout,
   after: Layout,
   labelOf: (id: string) => string,
): ActionInput[] {
   const target = (id: string): VoiceTarget => ({ id, label: labelOf(id), type: "panel" });
   const name = (id: string) => `panel "${shortText(labelOf(id))}"`;
   const was = openPanels(before);
   const now = openPanels(after);
   const out: ActionInput[] = [];
   const opened = [...now].filter((id) => !was.has(id));
   const closed = [...was].filter((id) => !now.has(id));
   const pairs: [string, string][] = [];
   for (const o of [...opened]) {
      const c = closed.find((id) => zoneOf(before, id) === zoneOf(after, o));
      if (c === undefined) continue;
      pairs.push([c, o]);
      opened.splice(opened.indexOf(o), 1);
      closed.splice(closed.indexOf(c), 1);
   }
   while (opened.length && closed.length) pairs.push([closed.shift()!, opened.shift()!]);
   for (const [c, o] of pairs)
      out.push(
         switchAction(
            { kind: "panel.close", target: target(c) },
            { kind: "panel.open", target: target(o) },
         ),
      );
   for (const id of opened) out.push({ kind: "panel.open", target: target(id) });
   for (const id of closed)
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

/** The attribute that names the panel an element is in (on each docked panel's root). */
export const PANEL_ATTR = "data-panel-id";

const labelIn = (panels: readonly { id: string; label: string }[], id: string) =>
   panels.find((p) => p.id === id)?.label ?? id;

/**
 * The panel the user works in now: the expanded one, else the one with focus, else the one last opened
 * or clicked in (while still open); null: none.
 */
export function activePanel(
   lay: Layout,
   focused: Element | null,
   last: string | null,
): string | null {
   if (lay.expanded) return lay.expanded;
   const open = openPanels(lay);
   const inFocus = focused?.closest(`[${PANEL_ATTR}]`)?.getAttribute(PANEL_ATTR);
   if (inFocus && open.has(inFocus)) return inFocus;
   return last && open.has(last) ? last : null;
}

/**
 * The chat window's voice sources (ADR 0044): panel changes in the layout, clicks and text selections in
 * messages, the active panel (the live text shows it), and the panels' names as hotwords.
 */
export function useVoiceSources(lay: Layout, panels: readonly { id: string; label: string }[]) {
   const list = useRef(panels);
   list.current = panels;
   const prev = useRef(lay);
   /** The panel last opened or clicked in. */
   const last = useRef<string | null>(null);
   /** A lone open or close, held `SWITCH_MS` in case its other half comes in the next layout change. */
   const held = useRef<{ a: ActionInput; timer: ReturnType<typeof setTimeout> } | null>(null);
   const flush = useRef(() => {
      const h = held.current;
      if (!h) return;
      clearTimeout(h.timer);
      held.current = null;
      recordChat(h.a);
   }).current;
   useEffect(() => flush, [flush]);
   // A held open or close goes in when the recording stops (sources stop before the recording ends).
   useActionSource("chat", () => flush);
   useEffect(() => {
      const before = prev.current;
      prev.current = lay;
      if (before === lay) return;
      const was = openPanels(before);
      const opened = [...openPanels(lay)].filter((id) => !was.has(id));
      if (opened.length) last.current = opened.at(-1)!;
      if (!recordingActions("chat")) return;
      const now = performance.now();
      for (const a of layoutActions(before, lay, (id) => labelIn(list.current, id))) {
         const h = held.current;
         const lone = a.kind === "panel.open" || a.kind === "panel.close";
         if (lone && h && h.a.kind !== a.kind && now - (h.a.at ?? now) <= SWITCH_MS) {
            clearTimeout(h.timer);
            held.current = null;
            const b = { ...a, at: now };
            recordChat(a.kind === "panel.open" ? switchAction(h.a, b) : switchAction(b, h.a));
            continue;
         }
         flush();
         if (!lone) {
            recordChat(a);
            continue;
         }
         held.current = { a: { ...a, at: now }, timer: setTimeout(flush, SWITCH_MS) };
      }
   }, [lay, flush]);
   useHotwords("chat", () => ({
      labels: list.current.map((p) => ({ id: p.id, label: p.label })),
   }));
   useActionSource("chat", messageSource);
   // A click in a panel makes it the active one (no action of its own).
   useActionSource(
      "chat",
      () => {
         const onDown = (e: PointerEvent) => {
            const id = (e.target instanceof Element ? e.target : null)
               ?.closest(`[${PANEL_ATTR}]`)
               ?.getAttribute(PANEL_ATTR);
            if (id) last.current = id;
         };
         document.addEventListener("pointerdown", onDown, true);
         return () => document.removeEventListener("pointerdown", onDown, true);
      },
      () => {
         const id = activePanel(prev.current, document.activeElement, last.current);
         return id ? `${labelIn(list.current, id)} panel` : null;
      },
   );
}
