import type { VoiceAction, VoiceLabel, VoiceSurface, VoiceTarget } from "@harness/api";
import { useEffect, useRef } from "react";

// What a Frontend tells a Voice Recording (ADR 0047): UI actions while the user speaks, and the words on
// screen (labels) the speech model should prefer. Sources register per surface. Action sources listen
// only while a recording on their surface runs: no listeners and no cost otherwise. Actions carry ids and
// short labels only, never file contents or whole messages.

/** A UI action as a source reports it: times in `performance.now()` ms (default: now). */
export type ActionInput = Omit<VoiceAction, "t_ms" | "end_ms" | "perf_ms"> & {
   at?: number;
   end?: number;
   /**
    * The gesture the action belongs to (a drag, a resize, typing in one label). Actions with the same
    * gesture, kind and target become one: see `ActionLog.push`. Not sent.
    */
   gesture?: string;
};

/** Called when a recording starts with `emit`; returns the function that stops listening. */
export type ActionSource = (emit: (a: ActionInput) => void) => () => void;

/**
 * What a source knows is active now (`panel "Files"`, `selected rect "Login"`); null: nothing. Optional:
 * the live text shows it while recording. Read about 10 times a second, so keep it cheap.
 */
export type ActionContext = () => string | null;

/** The words and labels on screen now. */
export type HotwordSource = () => { hotwords?: string[]; labels?: VoiceLabel[] };

/** At most this many actions per recording; one note at the end says how many more there were. */
export const MAX_ACTIONS = 500;
/** Labels, selected text and other strings in an action are cut to this many characters. */
export const MAX_LABEL = 80;
/** A click and a text selection in the same place within this time are one action; so are repeats. */
export const MERGE_MS = 1500;
/** Moves and resizes of the same target with gaps up to this become one action (without a gesture). */
export const CONTINUE_MS = 1000;
/** The pointer must rest this long on an element to count as a hover. */
export const HOVER_DWELL_MS = 600;
const MAX_HOTWORDS = 100;
const MAX_LABELS = 100;
/** One source gives at most this many labels: a long task list leaves room for the panels' names. */
const MAX_PER_SOURCE = 50;
/** Only short labels are hotwords: a speech model gains nothing from a long title. */
const HOTWORD_WORDS = 4;
const HOTWORD_CHARS = 40;
/** How far back a move looks for the move it continues (another target's moves may come between). */
const CONTINUE_LOOKBACK = 10;
/** A `text` (the Frontend's own description) may hold a label and a bit more. */
const MAX_TEXT = MAX_LABEL * 2;

/** `s` on one line, cut to `max` characters. */
export function shortText(s: string, max = MAX_LABEL): string {
   const t = s.replace(/\s+/g, " ").trim();
   return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
   !!v && typeof v === "object" && !Array.isArray(v);

/** Strings in a detail cut short; nested objects and arrays are dropped (a detail is flat). */
function cleanDetail(detail: unknown): unknown {
   if (!isRecord(detail)) return detail;
   const out: Record<string, unknown> = {};
   for (const [k, v] of Object.entries(detail)) {
      if (typeof v === "string") out[k] = shortText(v);
      else if (typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
   }
   return out;
}

function cleanTarget(t: VoiceTarget | undefined): VoiceTarget | undefined {
   if (!t) return t;
   return {
      ...(t.id !== undefined && { id: shortText(t.id, MAX_TEXT) }),
      ...(t.label !== undefined && { label: shortText(t.label) }),
      ...(t.type !== undefined && { type: t.type }),
   };
}

/** A continued action's detail: `from*` and `before` keep their first value, the rest takes the last. */
function continueDetail(first: unknown, next: unknown): unknown {
   if (!isRecord(first) || !isRecord(next)) return next ?? first;
   const out = { ...first, ...next };
   for (const k of Object.keys(first))
      if (k.startsWith("from") || k === "before") out[k] = first[k];
   return out;
}

const textOf = (detail: unknown) =>
   isRecord(detail) && typeof detail.text === "string" ? detail.text : null;

type Entry = { action: VoiceAction; perf: number; perfEnd: number; gesture?: string };

/**
 * The actions of one recording, with noise taken out as they come in:
 * - a continued gesture is one action: moves and resizes of the same target (or actions with the same
 *   `gesture`) keep the first start and `from*`/`before` values, and take the last end and other values;
 * - a text selection (`detail.text`) right after a click on the same target goes into that click;
 * - a repeat of the last action (same kind, target and detail) within `MERGE_MS` is dropped;
 * - a hover of the target the last action was on is dropped;
 * - after `max` actions the rest are only counted.
 * Times go through `toAudioMs` (the recording's clock) when an action comes in.
 */
export class ActionLog {
   private items: Entry[] = [];
   private dropped = 0;

   constructor(
      private readonly toAudioMs: (perf: number) => number,
      private readonly max = MAX_ACTIONS,
   ) {}

   private ms = (perf: number) => Math.round(this.toAudioMs(perf));

   private setEnd(e: Entry, perfEnd: number) {
      e.perfEnd = Math.max(e.perfEnd, perfEnd);
      if (e.perfEnd > e.perf) e.action.end_ms = this.ms(e.perfEnd);
   }

   push(input: ActionInput) {
      const { at, end, gesture, ...rest } = input;
      const perf = at ?? performance.now();
      const perfEnd = end ?? perf;
      const target = cleanTarget(rest.target);
      const detail = cleanDetail(rest.detail);
      const text = rest.text ? shortText(rest.text, MAX_TEXT) : rest.text;
      const id = target?.id;
      const same = (e: Entry) => e.action.kind === rest.kind && e.action.target?.id === id;
      const last = this.items.at(-1);

      if (gesture !== undefined || /\.(move|resize)$/.test(rest.kind)) {
         const prev = this.items
            .slice(-CONTINUE_LOOKBACK)
            .reverse()
            .find((e) => e.action.target?.id === id);
         if (
            prev &&
            same(prev) &&
            (gesture !== undefined ? prev.gesture === gesture : perf - prev.perfEnd <= CONTINUE_MS)
         ) {
            prev.action.detail = continueDetail(prev.action.detail, detail);
            if (target) prev.action.target = target;
            if (text) prev.action.text = text;
            this.setEnd(prev, perfEnd);
            return;
         }
      }

      if (last && same(last) && Math.abs(perf - last.perf) <= MERGE_MS) {
         const sel = textOf(detail);
         if (sel !== null && textOf(last.action.detail) === null) {
            // A click, then a selection in what was clicked: one action at the earlier time.
            last.action.detail = isRecord(last.action.detail)
               ? { ...last.action.detail, ...(detail as Record<string, unknown>) }
               : detail;
            if (perf < last.perf) {
               last.perf = perf;
               last.action.t_ms = this.ms(perf);
               last.action.perf_ms = perf;
            }
            this.setEnd(last, perfEnd);
            return;
         }
         if (JSON.stringify(last.action.detail ?? null) === JSON.stringify(detail ?? null)) return;
      }
      if (/\.hover$/.test(rest.kind) && id !== undefined && last?.action.target?.id === id) return;

      if (this.items.length >= this.max) {
         this.dropped++;
         return;
      }
      const action: VoiceAction = {
         ...rest,
         ...(target && { target }),
         ...(detail !== undefined && { detail }),
         ...(text !== undefined && { text }),
         t_ms: this.ms(perf),
         perf_ms: perf,
      };
      if (action.target === undefined) delete action.target;
      const e: Entry = { action, perf, perfEnd: perf, ...(gesture !== undefined && { gesture }) };
      this.setEnd(e, perfEnd);
      this.items.push(e);
   }

   /** The actions in order of time, and a note when some were dropped. */
   list(): VoiceAction[] {
      const out = this.items.map((e) => e.action).sort((a, b) => a.t_ms - b.t_ms);
      if (this.dropped > 0)
         out.push({
            kind: "actions.dropped",
            t_ms: out.at(-1)?.t_ms ?? 0,
            text: `${this.dropped} more UI actions were not recorded`,
         });
      return out;
   }
}

const actionSources = new Map<VoiceSurface, Set<ActionSource>>();
const contextSources = new Map<VoiceSurface, Set<ActionContext>>();
const hotwordSources = new Map<VoiceSurface, Set<HotwordSource>>();

/** The recording that takes actions now (one per window), with the sources it listens to. */
let running: {
   surface: VoiceSurface;
   log: ActionLog;
   offs: Map<ActionSource, () => void>;
   /** Called after each action that came in. */
   changed: () => void;
} | null = null;

function add<T>(map: Map<VoiceSurface, Set<T>>, surface: VoiceSurface, v: T): () => void {
   let set = map.get(surface);
   if (!set) map.set(surface, (set = new Set()));
   set.add(v);
   return () => void set.delete(v);
}

function push(r: NonNullable<typeof running>, a: ActionInput) {
   r.log.push(a);
   r.changed();
}

function attach(r: NonNullable<typeof running>, source: ActionSource) {
   r.offs.set(
      source,
      source((a) => push(r, a)),
   );
}

/**
 * Adds a source of UI actions for recordings on `surface`: it starts listening when a recording starts
 * (at once when one runs) and stops with it. `current` (optional) says what is active now. Returns the
 * function that removes it.
 */
export function registerActionSource(
   surface: VoiceSurface,
   source: ActionSource,
   current?: ActionContext,
): () => void {
   const remove = add(actionSources, surface, source);
   const removeCurrent = current ? add(contextSources, surface, current) : () => {};
   if (running?.surface === surface) attach(running, source);
   return () => {
      remove();
      removeCurrent();
      const off = running?.offs.get(source);
      running?.offs.delete(source);
      off?.();
   };
}

/** What the sources of `surface` say is active now, joined; null when none knows. */
export function currentContext(surface: VoiceSurface): string | null {
   const parts: string[] = [];
   for (const c of contextSources.get(surface) ?? []) {
      const t = c();
      if (t) parts.push(shortText(t, MAX_TEXT));
   }
   return parts.length ? parts.join(" · ") : null;
}

/** Adds a source of words on screen for recordings on `surface`. Returns the function that removes it. */
export const registerHotwords = (surface: VoiceSurface, source: HotwordSource) =>
   add(hotwordSources, surface, source);

/** A recording on `surface` takes actions now. */
export const recordingActions = (surface: VoiceSurface) => running?.surface === surface;

/**
 * Records one action into the recording on `surface`; nothing when none runs. For actions a component
 * sees in its own handlers (a row click, a layout change).
 */
export function recordAction(surface: VoiceSurface, a: ActionInput) {
   if (running?.surface === surface) push(running, a);
}

/**
 * A made-up name, like the file `html-mxf36rqiuirg.html` or `shot_2026-12-07_at_11.52.43Z_2x.png`: a run
 * of 8+ letters and digits mixed, or more digits than letters. Nobody says it, and as a hotword it makes
 * the speech model hear it in place of whole sentences.
 */
const isMadeUpName = (s: string) =>
   /(?=[\p{L}\d]*\p{L})(?=[\p{L}\d]*\d)[\p{L}\d]{8,}/u.test(s) ||
   (s.match(/\d/g)?.length ?? 0) > (s.match(/\p{L}/gu)?.length ?? 0);

const isHotword = (s: string) =>
   s.length <= HOTWORD_CHARS &&
   s.split(" ").length <= HOTWORD_WORDS &&
   /\p{L}/u.test(s) &&
   !isMadeUpName(s);

/**
 * The words and labels of all sources of `surface`, without repeats (case does not count), cut short and
 * capped (in all, and per source). Short labels are hotwords too.
 */
export function collectHotwords(surface: VoiceSurface): {
   hotwords: string[];
   labels: VoiceLabel[];
} {
   const words = new Map<string, string>();
   const labels = new Map<string, VoiceLabel>();
   const addWord = (w: string) => {
      const t = shortText(w);
      if (t && isHotword(t) && words.size < MAX_HOTWORDS && !words.has(t.toLowerCase()))
         words.set(t.toLowerCase(), t);
   };
   for (const src of hotwordSources.get(surface) ?? []) {
      const r = src();
      for (const w of (r.hotwords ?? []).slice(0, MAX_PER_SOURCE)) addWord(w);
      for (const l of (r.labels ?? []).slice(0, MAX_PER_SOURCE)) {
         const label = shortText(l.label);
         if (!label) continue;
         const key = `${l.id ?? ""}\u0000${label.toLowerCase()}`;
         if (labels.size < MAX_LABELS && !labels.has(key))
            labels.set(key, { ...(l.id != null && { id: l.id }), label });
         addWord(label);
      }
   }
   return { hotwords: [...words.values()], labels: [...labels.values()] };
}

/**
 * Listens to all action sources of `surface` until `stop`, which returns the actions in audio ms (through
 * `toAudioMs`, the recording's clock), in order of time. `onChange` is called after each action that came
 * in (`list` has them so far). A second call while one runs replaces it.
 */
export function recordActions(
   surface: VoiceSurface,
   toAudioMs: (perf: number) => number,
   onChange: () => void = () => {},
): { stop(): VoiceAction[]; list(): VoiceAction[] } {
   running?.offs.forEach((off) => off());
   const r = {
      surface,
      log: new ActionLog(toAudioMs),
      offs: new Map<ActionSource, () => void>(),
      changed: onChange,
   };
   running = r;
   for (const src of actionSources.get(surface) ?? []) attach(r, src);
   let result: VoiceAction[] | null = null;
   return {
      list: () => result ?? r.log.list(),
      stop() {
         if (result) return result;
         // A source may still report a pending action as it stops.
         for (const off of r.offs.values()) off();
         r.offs.clear();
         if (running === r) running = null;
         result = r.log.list();
         return result;
      },
   };
}

/** Registers `get` as a hotword source of `surface` while the component is mounted (the latest `get`). */
export function useHotwords(surface: VoiceSurface, get: HotwordSource) {
   const ref = useRef(get);
   ref.current = get;
   useEffect(() => registerHotwords(surface, () => ref.current()), [surface]);
}

/**
 * Registers `source` as an action source of `surface` while the component is mounted (the latest `source`
 * and `current`).
 */
export function useActionSource(
   surface: VoiceSurface,
   source: ActionSource,
   current?: ActionContext,
) {
   const ref = useRef({ source, current });
   ref.current = { source, current };
   const hasCurrent = !!current;
   useEffect(
      () =>
         registerActionSource(
            surface,
            (emit) => ref.current.source(emit),
            hasCurrent ? () => ref.current.current?.() ?? null : undefined,
         ),
      [surface, hasCurrent],
   );
}

/**
 * Reports a hover (`el.hover`) when the pointer rests `HOVER_DWELL_MS` on one target under `root`. `find`
 * names the target of an element (null: none). The action's time is when the pointer arrived. A press or
 * a drag is no hover. Returns the function that stops listening.
 */
export function watchHover(
   root: HTMLElement,
   find: (el: Element) => VoiceTarget | null,
   emit: (a: ActionInput) => void,
): () => void {
   let cur: { target: VoiceTarget; timer: ReturnType<typeof setTimeout> } | null = null;
   const clear = () => {
      if (cur) clearTimeout(cur.timer);
      cur = null;
   };
   const over = (e: PointerEvent) => {
      if (e.buttons) return clear();
      const t = e.target instanceof Element ? find(e.target) : null;
      if (t && cur && t.id === cur.target.id) return;
      clear();
      if (!t) return;
      const at = performance.now();
      cur = {
         target: t,
         timer: setTimeout(
            () => emit({ kind: "el.hover", target: t, at, detail: { dwellMs: HOVER_DWELL_MS } }),
            HOVER_DWELL_MS,
         ),
      };
   };
   const stop = () => clear();
   root.addEventListener("pointerover", over);
   root.addEventListener("pointerleave", stop);
   root.addEventListener("pointerdown", stop);
   return () => {
      clear();
      root.removeEventListener("pointerover", over);
      root.removeEventListener("pointerleave", stop);
      root.removeEventListener("pointerdown", stop);
   };
}
