import { startRecorder, stopRecorder } from "./actions/recorder";
import { Capture, type Source } from "./audio/capture";
import { canvasStore } from "./canvas/store";
import { PANELS, ROWS } from "./chat/data";
import { createStore } from "./store";
import { applyServerMsg, resetTranscript } from "./transcript/store";
import type { LabelRef } from "./timeline/labelFix";
import { WsClient, type WsStatus } from "./ws";

export type SessionState = {
  status: "idle" | "starting" | "recording" | "stopping";
  source: Source;
  boost: boolean;
  /** Hotword count sent at the last start. null = none sent. */
  hotwordsSent: number | null;
  ws: WsStatus;
  samples: string[];
  error: string | null;
};

export const sessionStore = createStore<SessionState>({
  status: "idle",
  source: { kind: "mic" },
  boost: true,
  hotwordsSent: null,
  ws: "closed",
  samples: [],
  error: null,
});
export const levelStore = createStore(0);

export const ws = new WsClient();
ws.onMessage = applyServerMsg;
ws.onStatus = (s) => sessionStore.set((x) => ({ ...x, ws: s }));

export function connect() {
  ws.connect();
  fetch("/api/samples")
    .then((r) => r.json())
    .then((samples: string[]) => sessionStore.set((s) => ({ ...s, samples })))
    .catch(() => {});
}

/** Labels visible on screen: canvas elements, chat rows, panel names. */
export function onScreenLabels(): LabelRef[] {
  const refs: LabelRef[] = canvasStore.get().els.map((e) => ({ id: e.id, label: e.label }));
  for (const p of PANELS) {
    refs.push({ id: `panel:${p}`, label: p });
    for (const r of ROWS[p]) refs.push({ id: r.id, label: r.label });
  }
  return refs;
}

let capture: Capture | null = null;
let fileTimer: ReturnType<typeof setTimeout> | null = null;

export async function startRecording() {
  const s = sessionStore.get();
  if (s.status !== "idle" || !ws.isOpen) return;
  sessionStore.set((x) => ({ ...x, status: "starting", error: null }));
  resetTranscript();
  const hotwords = s.boost ? [...new Set(onScreenLabels().map((l) => l.label))] : [];
  ws.sendJson({
    type: "start",
    sampleRate: 16000,
    source: s.source.kind,
    partialIntervalMs: 500,
    vadSilenceMs: 700,
    ...(hotwords.length ? { hotwords, hotwordAlpha: 1.0 } : {}),
  });
  const cap = new Capture();
  capture = cap;
  try {
    await cap.start(s.source, {
      onChunk: (samples) => ws.sendAudio(samples),
      onLevel: (rms) => levelStore.set(rms),
      onFileEnded: () => {
        fileTimer = setTimeout(() => void stopRecording(), 1000);
      },
    });
  } catch (e) {
    ws.sendJson({ type: "stop" });
    await cap.stop();
    capture = null;
    sessionStore.set((x) => ({ ...x, status: "idle", error: String(e) }));
    return;
  }
  startRecorder(() => cap.now());
  sessionStore.set((x) => ({
    ...x,
    status: "recording",
    hotwordsSent: hotwords.length ? hotwords.length : null,
  }));
}

export async function stopRecording() {
  if (sessionStore.get().status !== "recording" || !capture) return;
  sessionStore.set((x) => ({ ...x, status: "stopping" }));
  if (fileTimer) clearTimeout(fileTimer);
  fileTimer = null;
  const cap = capture;
  capture = null;
  stopRecorder();
  await cap.stop();
  levelStore.set(0);
  ws.sendJson({ type: "stop" });
  sessionStore.set((x) => ({ ...x, status: "idle" }));
}
