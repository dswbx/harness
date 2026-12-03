import { NodeResizer, type NodeProps } from "@xyflow/react";
import { marked } from "marked";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MarkdownShape } from "../doc";
import type { FlowNode } from "../flow";
import { record, updateShape } from "../store";
import { HiddenHandle, useNodeUi } from "./shapes";

// Look copied from packages/frontend-chat PromptBox: rounded-2xl card, bg-card,
// px-3 pt-3 pb-2, text-sm editor with px-1, footer row with muted text-xs.

export function MarkdownNode({ id, data, selected }: NodeProps<FlowNode>) {
  const s = data.shape as MarkdownShape;
  const { editing, single, hover } = useNodeUi(id);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const html = useMemo(() => marked.parse(s.text, { async: false }), [s.text]);
  const ta = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ta.current;
    if (!editing || mode !== "edit" || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing, mode]);
  useEffect(() => {
    if (!editing) setMode("edit");
  }, [editing]);

  const lines = s.text.split("\n").length;
  return (
    <div
      className={`md-box flex h-full w-full flex-col rounded-2xl border bg-card px-3 pb-2 pt-3 transition-colors ${
        editing ? "border-ring/60 shadow-overlay" : "border-card shadow-sm"
      } ${hover ? "is-drop-target" : ""}`}
    >
      <NodeResizer isVisible={selected && single && !editing} minWidth={200} minHeight={120} color="var(--sel)" handleClassName="tl-handle" lineClassName="tl-line" onResizeStart={() => record()} />
      <HiddenHandle />
      <div className={`relative min-h-0 flex-1 ${editing ? "nodrag nowheel nopan" : ""}`}>
        {editing && mode === "edit" ? (
          <textarea
            ref={ta}
            value={s.text}
            spellCheck={false}
            onChange={(e) => updateShape(id, { text: e.target.value }, { record: false })}
            onKeyDown={(e) => e.stopPropagation()}
            className="h-full w-full resize-none bg-transparent px-1 font-sans text-sm leading-5 text-foreground outline-none placeholder:text-muted-foreground/50"
            placeholder="Write markdown…"
          />
        ) : (
          <div
            className={`md h-full px-1 text-sm ${editing ? "select-text overflow-y-auto" : "overflow-hidden"}`}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: local spike content
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
        {!editing && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-linear-to-t from-card to-transparent" />}
      </div>
      <div className="flex items-center gap-1 pt-1 text-xs text-muted-foreground">
        <span className="px-1">Markdown</span>
        {editing && <span className="tabular-nums">· {lines} lines</span>}
        <span className="flex-1" />
        {editing ? (
          <div className="nodrag flex gap-0.5 rounded-md bg-muted p-0.5">
            {(["edit", "preview"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`rounded px-2 py-0.5 capitalize ${mode === m ? "bg-accent text-foreground" : "hover:text-foreground"}`}
              >
                {m}
              </button>
            ))}
          </div>
        ) : (
          <span className="opacity-60">double-click to edit</span>
        )}
      </div>
    </div>
  );
}
