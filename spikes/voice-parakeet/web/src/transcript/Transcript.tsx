import { transcriptStore } from "./store";
import { fmtTime } from "../timeline/markdown";

export function Transcript() {
  const t = transcriptStore.use();
  return (
    <div className="flex h-full flex-col gap-2 overflow-auto p-3 text-sm">
      <div className="rounded bg-card p-2">
        {t.finals.map((u) => (
          <span key={u.utt}>{u.text} </span>
        ))}
        {t.partial && <span className="text-muted-foreground">{t.partial.text}</span>}
        {!t.finals.length && !t.partial && <span className="text-muted-foreground">No speech yet.</span>}
      </div>
      <ul className="space-y-1.5">
        {t.finals.map((u) => (
          <li key={u.utt} className="rounded border p-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>#{u.utt}</span>
              <span>
                {fmtTime(u.startMs)}-{fmtTime(u.endMs)}
              </span>
              <span className="rounded bg-muted px-1.5">{u.endReason}</span>
              <span>decode {Math.round(u.decodeMs)}ms</span>
              <span>
                VAD end {u.vadEndMs === null ? "-" : fmtTime(u.vadEndMs)} / EOU{" "}
                {u.eouMs === null ? "-" : fmtTime(u.eouMs)}
              </span>
            </div>
            <div className="mt-1">{u.text}</div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {u.segments.map((s, i) => (
                <span key={i} className="rounded bg-muted px-1.5 py-0.5 text-xs" title={s.text}>
                  {s.lang ? `${s.lang.code}${s.lang.reliable === false ? "?" : ""} ${(s.lang.confidence * 100).toFixed(0)}%` : "?"}: {s.text}
                </span>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
