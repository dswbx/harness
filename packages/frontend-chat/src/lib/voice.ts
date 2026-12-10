import type { VoiceTarget } from "@harness/api";
import type { PromptVoice } from "@harness/frontend-kit/prompt";
import { QUOTABLE } from "@harness/frontend-kit/review";
import {
   type ActionInput,
   type ActionSource,
   recordAction,
   shortText,
} from "@harness/frontend-kit/voice";

/** Voice input in the chat's prompt boxes (ADR 0044). Constant objects: the prompt box keeps its hold-key listener. */
export const CHAT_VOICE: PromptVoice = { surface: "chat" };
/** The Main Thread's prompt box: it gets the hold key while no other box has focus. */
export const CHAT_MAIN_VOICE: PromptVoice = { surface: "chat", main: true };

/** Records a UI action into the chat's Voice Recording; nothing when none runs. */
export const recordChat = (a: ActionInput) => recordAction("chat", a);

/** A row the user selected (a task, a file): `selected <type> "<label>"<where>`. */
export function rowAction(target: Required<VoiceTarget>, where = ` (#${target.id})`): ActionInput {
   return {
      kind: "row.select",
      target,
      text: `selected ${target.type} "${shortText(target.label)}"${where}`,
   };
}

/** A file as an action's target: its path and its name. */
export const fileTarget = (path: string, type = "file"): Required<VoiceTarget> => ({
   id: path,
   label: path.slice(path.lastIndexOf("/") + 1),
   type,
});

/** A selection settles this long after its last change (a drag goes on). */
const SETTLE_MS = 300;
/** Clicks on these are not clicks on the message they sit in. */
const CONTROLS = "button, a, input, textarea, [role=menu], [role=menuitem], [contenteditable]";

const elementOf = (n: Node | null) => (n instanceof Element ? n : (n?.parentElement ?? null));

/** The text of `el` on one line, without its buttons ("Show more"), up to about `max` characters. */
export function visibleText(el: Element, max = Number.POSITIVE_INFINITY): string {
   const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
   let out = "";
   for (let n = walk.nextNode(); n && out.length < max; n = walk.nextNode())
      if (!n.parentElement?.closest("button")) out += n.textContent ?? "";
   return out.replace(/\s+/g, " ").trim();
}

/** A message row (`data-item-id`) as an action's target: its id and the start of its text. */
function messageTarget(el: HTMLElement): VoiceTarget {
   return {
      id: el.dataset.itemId!,
      label: shortText(visibleText(el, 200)),
      type: `${el.dataset.itemRole ?? "agent"} message`,
   };
}

/**
 * Clicks on messages and text selected in messages or in quotable text (the plan, an artifact), while a
 * chat recording runs. A click and a selection in the same message become one action (`ActionLog`); a
 * selection of a whole message says no more than the click, so it carries no text.
 */
export const messageSource: ActionSource = (emit) => {
   const onClick = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el || el.closest(CONTROLS)) return;
      const m = el.closest<HTMLElement>("[data-item-id]");
      if (m) emit({ kind: "message.select", target: messageTarget(m) });
   };
   let first: number | null = null;
   let lastChange = 0;
   let timer: ReturnType<typeof setTimeout> | undefined;
   const settle = () => {
      clearTimeout(timer);
      timer = undefined;
      const at = first ?? performance.now();
      first = null;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      const text = sel.toString().replace(/\s+/g, " ").trim();
      const anchor = elementOf(sel.anchorNode);
      const focus = elementOf(sel.focusNode);
      if (!text || !anchor || !focus) return;
      const times = { at, end: lastChange };
      const m = anchor.closest<HTMLElement>("[data-item-id]");
      if (m) {
         if (m !== focus.closest("[data-item-id]")) return;
         const whole = text === visibleText(m);
         emit({
            kind: "message.select",
            target: messageTarget(m),
            ...times,
            ...(!whole && { detail: { text } }),
         });
         return;
      }
      const q = anchor.closest<HTMLElement>(`[${QUOTABLE}]`);
      if (!q || q !== focus.closest(`[${QUOTABLE}]`)) return;
      const source = q.dataset.source ?? "message";
      emit({
         kind: "text.select",
         target: { label: q.dataset.label ?? source, type: source },
         detail: { text },
         ...times,
      });
   };
   const onSelection = () => {
      const now = performance.now();
      first ??= now;
      lastChange = now;
      clearTimeout(timer);
      timer = setTimeout(settle, SETTLE_MS);
   };
   document.addEventListener("click", onClick, true);
   document.addEventListener("selectionchange", onSelection);
   return () => {
      // A selection still settling when the recording stops still counts.
      if (timer !== undefined) settle();
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("selectionchange", onSelection);
   };
};
