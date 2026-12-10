import { createStore } from "../store";
import type { ClockMethod } from "../audio/clock";
import type { Action, ActionKind, Target } from "./types";

type State = { recording: boolean; actions: Action[]; method: ClockMethod | null };

export const recorderStore = createStore<State>({ recording: false, actions: [], method: null });

type Now = () => { tMs: number; method: ClockMethod };
let nowFn: Now | null = null;

/** Clear old actions and start accepting new ones. */
export function startRecorder(now: Now) {
  nowFn = now;
  recorderStore.set({ recording: true, actions: [], method: null });
}

export function stopRecorder() {
  nowFn = null;
  recorderStore.set((s) => ({ ...s, recording: false }));
}

export function isRecording() {
  return recorderStore.get().recording;
}

/** Current audio time, or null when not recording. Call at the moment an interaction starts. */
export function nowMs(): number | null {
  return recorderStore.get().recording && nowFn ? nowFn().tMs : null;
}

export function record(
  kind: ActionKind,
  target: Target,
  detail: Action["detail"] = {},
  opts: { tMs?: number | null; endMs?: number } = {},
) {
  if (!recorderStore.get().recording || !nowFn) return;
  const n = nowFn();
  const action: Action = {
    tMs: opts.tMs ?? n.tMs,
    kind,
    target,
    detail,
    ...(opts.endMs !== undefined ? { endMs: opts.endMs } : {}),
  };
  recorderStore.set((s) => ({ ...s, method: n.method, actions: [...s.actions, action] }));
}

/**
 * Record a message selection, merged with a click on the same message just before it.
 * A triple-click fires a click (message.select) and then a selection of the whole text;
 * that is one intent, so it becomes one event.
 */
export function recordMessageSelect(target: Target, text?: string, full = false) {
  const st = recorderStore.get();
  if (!st.recording || !nowFn) return;
  const n = nowFn();
  const last = st.actions.at(-1);
  const sameClick =
    last?.kind === "message.select" && last.target.id === target.id && !last.detail.text && n.tMs - last.tMs < 1500;
  if (sameClick && full) return; // whole message after a click: the click already says it
  if (sameClick && text) {
    // Part of the message after a click: keep the click time, add the text.
    const merged: Action = { ...last, detail: { text } };
    recorderStore.set((s) => ({ ...s, actions: [...s.actions.slice(0, -1), merged] }));
    return;
  }
  record("message.select", target, full || !text ? {} : { text });
}
