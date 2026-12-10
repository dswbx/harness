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
