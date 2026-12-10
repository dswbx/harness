import { transcriptStore } from "./store";

export function EventLog() {
  const t = transcriptStore.use();
  return (
    <details className="border-t">
      <summary className="cursor-pointer px-3 py-1.5 text-xs text-muted-foreground">
        Raw events ({t.log.length})
      </summary>
      <pre className="max-h-48 overflow-auto px-3 pb-2 font-mono text-[11px] text-muted-foreground">
        {t.log
          .slice()
          .reverse()
          .map((l) => JSON.stringify(l.msg))
          .join("\n")}
      </pre>
    </details>
  );
}
