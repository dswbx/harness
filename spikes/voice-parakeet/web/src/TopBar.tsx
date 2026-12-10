import { useEffect } from "react";
import { recorderStore } from "./actions/recorder";
import { levelStore, sessionStore, startRecording, stopRecording } from "./session";
import { transcriptStore } from "./transcript/store";

const fmt = (n: number | null, unit = "ms") => (n === null ? "-" : `${Math.round(n)}${unit}`);

export function TopBar() {
  const s = sessionStore.use();
  const t = transcriptStore.use();
  const level = levelStore.use();
  const rec = recorderStore.use();
  const recording = s.status === "recording";
  const busy = s.status === "starting" || s.status === "stopping";

  // Hold Space to record (when focus is not in a text field).
  useEffect(() => {
    let byKey = false;
    const inField = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest("input, textarea, select, button");
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || inField(e)) return;
      e.preventDefault();
      if (sessionStore.get().status === "idle") {
        byKey = true;
        void startRecording();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !byKey) return;
      byKey = false;
      void stopRecording();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  const sourceValue = s.source.kind === "mic" ? "mic" : `file:${s.source.name}`;

  return (
    <header className="flex flex-wrap items-center gap-4 border-b px-4 py-2">
      <button
        onClick={() => void (recording ? stopRecording() : startRecording())}
        disabled={busy || s.ws !== "open"}
        className={`rounded px-3 py-1.5 text-sm font-medium disabled:opacity-40 ${
          recording ? "bg-red-600" : "bg-blue-600"
        }`}
      >
        {recording ? "Stop" : "Record"}
      </button>
      <select
        value={sourceValue}
        disabled={s.status !== "idle"}
        onChange={(e) => {
          const v = e.target.value;
          sessionStore.set((x) => ({
            ...x,
            source: v === "mic" ? { kind: "mic" } : { kind: "file", name: v.slice(5) },
          }));
        }}
        className="rounded border bg-card px-2 py-1 text-sm"
      >
        <option value="mic">Microphone</option>
        {s.samples.map((n) => (
          <option key={n} value={`file:${n}`}>
            {n}
          </option>
        ))}
      </select>
      <label className="flex items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          checked={s.boost}
          disabled={s.status !== "idle"}
          onChange={(e) => sessionStore.set((x) => ({ ...x, boost: e.target.checked }))}
        />
        Boost on-screen labels
      </label>
      <div className="h-2 w-24 overflow-hidden rounded bg-muted" title="mic level">
        <div className="h-full bg-green-400" style={{ width: `${Math.min(100, level * 400)}%` }} />
      </div>
      <span className="flex items-center gap-1.5 text-sm" title="VAD state">
        <span className={`h-2.5 w-2.5 rounded-full ${t.speaking ? "bg-green-400" : "bg-muted-foreground/40"}`} />
        {t.speaking ? "speaking" : "silent"}
      </span>
      <div className="ml-auto flex flex-wrap gap-x-4 text-xs text-muted-foreground">
        <span>ws: {s.ws}</span>
        <span>
          models: tdt {t.ready ? "ok" : "-"} / vad {t.ready?.vad ?? "-"} / eou {t.ready ? String(t.ready.eou) : "-"}
        </span>
        <span>partial {fmt(t.lastPartialDecodeMs)}</span>
        <span>final {fmt(t.lastFinalDecodeMs)}</span>
        <span>RTF {t.rtf === null ? "-" : t.rtf.toFixed(2)}</span>
        <span>
          hotwords: {s.hotwordsSent === null ? (s.boost ? "none sent" : "off") : `sent ${s.hotwordsSent}`}
        </span>
        <span>clock: {rec.method ?? "-"}</span>
        <span>actions: {rec.actions.length}</span>
      </div>
      {(s.error || t.error) && <div className="w-full text-xs text-red-400">{s.error ?? t.error}</div>}
    </header>
  );
}
