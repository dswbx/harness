import type { VoiceAction } from "../generated";

// How a voice timeline describes a UI action (ADR 0047). A copy of `describe_action` and `fmt_time` in
// `crates/harness-voice/src/timeline.rs`, word for word: the live text shows what the Agent will get, and
// the browser mock writes its timeline with it. Change both together (`voiceAction.test.ts` pins cases
// that the Rust tests also pin).

const isRecord = (v: unknown): v is Record<string, unknown> =>
   !!v && typeof v === "object" && !Array.isArray(v);

/** A detail value as text: a string as is, null or missing as empty, anything else as JSON. */
function strOf(v: unknown): string {
   if (typeof v === "string") return v;
   if (v === undefined || v === null) return "";
   return JSON.stringify(v);
}

/** A detail value as a number: a number, or a string that is one; else NaN. */
function numOf(v: unknown): number {
   if (typeof v === "number") return v;
   if (typeof v === "string" && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v)) return Number(v);
   return Number.NaN;
}

const signed = (n: number) => (n === 0 ? "+0" : n > 0 ? `+${n}` : `${n}`);

/**
 * The action's own text, or a description from its kind and target: `selected rect "Login" (#r1)`,
 * `moved #r1 (+40, -12)`. Other kinds get a generic one: `<kind> <type> "<label>" (#id)`. `ids: false`
 * is for people: no element ids (`moved rect "Login" (+40, -12)`), as `describe_action_for_people`.
 */
export function describeVoiceAction(a: VoiceAction, opts: { ids?: boolean } = {}): string {
   if (a.text?.trim()) return a.text;
   const ids = opts.ids ?? true;
   const id = a.target?.id ?? "";
   const label = `"${a.target?.label ?? ""}"`;
   const type = a.target?.type ?? "";
   const ref = id && ids ? ` (#${id})` : "";
   // What an element is called where the Agent text names it by id alone.
   const el = ids ? `#${id}` : a.target?.label ? `${type} ${label}` : type;
   const detail = isRecord(a.detail) ? a.detail : {};
   const d = (k: string) => strOf(detail[k]);
   const n = (k: string) => numOf(detail[k]);
   switch (a.kind) {
      case "panel.open":
         return `opened panel ${label}`;
      case "panel.switch":
         return `switched panel "${d("from")}" → "${d("to")}"`;
      case "row.select":
         return `selected row ${label}${ref}`;
      case "text.select":
         return `selected text "${d("text")}" in ${label}`;
      case "message.select":
         return d("text")
            ? `selected text "${d("text")}" in message ${label}`
            : `selected message ${label}`;
      case "el.select":
         return `selected ${type} ${label}${ref}`;
      case "el.deselect":
         return `deselected ${type} ${label}${ref}`;
      case "el.move":
         return `moved ${el} (${signed(n("toX") - n("fromX"))}, ${signed(n("toY") - n("fromY"))})`;
      case "el.edit":
         return `edited ${ids ? el : type} label "${d("before")}" -> "${d("after")}"`;
      case "el.color":
         return `colored ${el} ${d("from")} -> ${d("to")}`;
      case "el.delete":
         return `deleted ${type} ${label}${ref}`;
      case "el.hover":
         return `hover ${type} ${label}${ref}`;
      default:
         return `${a.kind}${type ? ` ${type}` : ""}${a.target?.label ? ` ${label}` : ""}${ref}`;
   }
}

/** A timeline time: `mm:ss.t`, tenths rounded down (`fmt_time`). */
export function formatVoiceTime(ms: number): string {
   const tenths = Math.max(0, Math.floor(ms / 100)) || 0;
   const s = Math.floor(tenths / 10);
   const pad = (x: number) => String(x).padStart(2, "0");
   return `${pad(Math.floor(s / 60))}:${pad(s % 60)}.${tenths % 10}`;
}
