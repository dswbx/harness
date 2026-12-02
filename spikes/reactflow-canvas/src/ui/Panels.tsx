import { useReactFlow, useViewport } from "@xyflow/react";
import { useEffect, useState } from "react";
import type { Doc } from "../doc";
import { getState, record, resetDoc, setState, useStore } from "../store";

export function ZoomControls() {
  const { zoom } = useViewport();
  const rf = useReactFlow();
  const grid = useStore((s) => s.grid);
  const b = "grid h-8 min-w-8 place-items-center rounded-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground";
  return (
    <div className="panel pointer-events-auto absolute bottom-3 left-3 flex items-center gap-0.5 p-1 text-xs">
      <button type="button" className={b} title="Zoom out" onClick={() => rf.zoomOut({ duration: 150 })}>
        −
      </button>
      <button type="button" className={`${b} w-14 tabular-nums`} title="Reset to 100% (⇧0)" onClick={() => rf.zoomTo(1, { duration: 150 })}>
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className={b} title="Zoom in" onClick={() => rf.zoomIn({ duration: 150 })}>
        +
      </button>
      <button type="button" className={b} title="Zoom to fit (⇧1)" onClick={() => rf.fitView({ padding: 0.2, duration: 200 })}>
        Fit
      </button>
      <span className="mx-0.5 h-5 w-px bg-border" />
      <button type="button" className={`${b} ${grid ? "text-foreground" : ""}`} title="Toggle dots" onClick={() => setState({ grid: !grid })}>
        Dots
      </button>
    </div>
  );
}

/** Shows our own JSON doc. Edit and apply it to judge how agent-editable the format is. */
export function DebugPanel() {
  const open = useStore((s) => s.debug);
  const doc = useStore((s) => s.doc);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) setDraft(null);
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setState({ debug: !open })}
        className="panel pointer-events-auto absolute bottom-3 right-3 h-10 px-3 font-mono text-xs text-muted-foreground hover:text-foreground"
        title="Show document JSON"
      >
        {open ? "close" : "{ } json"}
      </button>
      {open && (
        <div className="panel pointer-events-auto absolute bottom-16 right-3 top-3 flex w-[420px] flex-col gap-2 p-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              doc.json · {doc.shapes.length} shapes · {JSON.stringify(doc).length} bytes
            </span>
            <span className="flex-1" />
            <button
              type="button"
              className="rounded bg-muted px-2 py-1 hover:bg-accent"
              onClick={() => {
                if (confirm("Reset to the demo document?")) resetDoc();
              }}
            >
              reset
            </button>
          </div>
          <textarea
            spellCheck={false}
            className="min-h-0 flex-1 resize-none rounded-lg bg-background p-2 font-mono text-[11px] leading-4 text-foreground outline-none"
            value={draft ?? JSON.stringify(doc, null, 2)}
            onChange={(e) => {
              setDraft(e.target.value);
              setError("");
            }}
          />
          <div className="flex items-center gap-2 text-xs">
            <span className="flex-1 text-[var(--color-destructive)]">{error}</span>
            {draft != null && (
              <>
                <button type="button" className="rounded bg-muted px-2 py-1 hover:bg-accent" onClick={() => setDraft(null)}>
                  discard
                </button>
                <button
                  type="button"
                  className="rounded bg-[var(--sel)] px-2 py-1 text-white"
                  onClick={() => {
                    try {
                      const next = JSON.parse(draft) as Doc;
                      if (next.version !== 1 || !Array.isArray(next.shapes)) throw new Error("need { version: 1, shapes: [] }");
                      record();
                      setState({ doc: next, selection: getState().selection.filter((id) => next.shapes.some((s) => s.id === id)) });
                      setDraft(null);
                    } catch (err) {
                      setError(String(err));
                    }
                  }}
                >
                  apply
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function AreaToast() {
  const result = useStore((s) => s.areaResult);
  useEffect(() => {
    if (!result) return;
    const t = setTimeout(() => setState({ areaResult: null }), 6000);
    return () => clearTimeout(t);
  }, [result]);
  if (!result) return null;
  return (
    <div className="panel pointer-events-auto absolute bottom-3 left-1/2 max-w-[560px] -translate-x-1/2 px-3 py-2 font-mono text-xs">
      <div className="text-muted-foreground">area select (also in console)</div>
      <div>inside: [{result.inside.join(", ")}]</div>
      <div>touching: [{result.touching.join(", ")}]</div>
    </div>
  );
}
