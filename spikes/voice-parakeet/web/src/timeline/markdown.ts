import type { Action } from "../actions/types";
import type { Word } from "../ws";
import type { LabelFix } from "./labelFix";
import type { TimelineItem } from "./merge";

export function fmtTime(ms: number): string {
  const tenths = Math.max(0, Math.floor(ms / 100));
  const s = Math.floor(tenths / 10);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}.${tenths % 10}`;
}

const q = (s: string | number | undefined) => `"${s ?? ""}"`;
const signed = (n: number) => (n >= 0 ? `+${n}` : `${n}`);

export function describeAction(a: Action): string {
  const t = a.target;
  const ref = t.id ? ` (#${t.id})` : "";
  const d = a.detail;
  switch (a.kind) {
    case "panel.open":
      return `opened panel ${q(t.label)}`;
    case "row.select":
      return `selected row ${q(t.label)}${ref}`;
    case "text.select":
      return `selected text ${q(d.text)} in ${q(t.label)}`;
    case "message.select":
      return d.text
        ? `selected text ${q(d.text)} in message ${q(t.label)}`
        : `selected message ${q(t.label)}`;
    case "el.select":
      return `selected ${t.type} ${q(t.label)}${ref}`;
    case "el.deselect":
      return `deselected ${t.type} ${q(t.label)}${ref}`;
    case "el.move": {
      const dx = Number(d.toX) - Number(d.fromX);
      const dy = Number(d.toY) - Number(d.fromY);
      return `moved #${t.id} (${signed(dx)}, ${signed(dy)})`;
    }
    case "el.edit":
      return `edited #${t.id} label ${q(d.before)} -> ${q(d.after)}`;
    case "el.color":
      return `colored #${t.id} ${d.from} -> ${d.to}`;
    case "el.delete":
      return `deleted ${t.type} ${q(t.label)} (#${t.id})`;
    case "el.hover":
      return `hover ${t.type} ${q(t.label)}${ref}`;
  }
}

/** Hesitation sounds Parakeet writes out. Dropped from the agent output only. */
const FILLERS = new Set(["uh", "um", "uhm", "erm", "hmm", "mhm", "äh", "ähm", "öh", "euh"]);
const isFiller = (w: string) => FILLERS.has(w.toLowerCase().replace(/[^\p{L}]/gu, ""));

/** Join words without fillers. A filler's trailing punctuation moves to the word before it. */
export function joinWords(words: Word[]): string {
  const out: string[] = [];
  for (const { w } of words) {
    if (!isFiller(w)) {
      out.push(w);
      continue;
    }
    const tail = w.match(/[.,?!]+$/)?.[0];
    if (tail && out.length && !/[.,?!]$/.test(out[out.length - 1])) out[out.length - 1] += tail;
  }
  return out.join(" ");
}

/** Group consecutive words into one quoted line; each action is its own line. */
export function timelineToMarkdown(items: TimelineItem[], fixes: LabelFix[] = []): string {
  const lines: string[] = [];
  let group: Word[] = [];
  const flush = () => {
    const text = joinWords(group);
    if (text) lines.push(`[${fmtTime(group[0].startMs)}] "${text}"`);
    group = [];
  };
  for (const it of items) {
    if (it.type === "word") {
      group.push(it.word);
    } else {
      flush();
      lines.push(`[${fmtTime(it.action.tMs)}] → ${describeAction(it.action)}`);
    }
  }
  flush();
  if (fixes.length) {
    lines.push("", "Label fixes:");
    for (const f of fixes) lines.push(`- "${f.from}" → "${f.to}" (#${f.id})`);
  }
  return lines.join("\n");
}
