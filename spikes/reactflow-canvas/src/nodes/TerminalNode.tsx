import { NodeResizer, type NodeProps } from "@xyflow/react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import type { TerminalShape } from "../doc";
import type { FlowNode } from "../flow";
import { attachShell } from "../shell";
import { record } from "../store";
import { HiddenHandle, useNodeUi } from "./shapes";

export function TerminalNode({ id, data, selected }: NodeProps<FlowNode>) {
  const s = data.shape as TerminalShape;
  const { editing, single, hover } = useNodeUi(id);
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const [size, setSize] = useState("");

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const t = new Terminal({
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: 12,
      lineHeight: 1.25,
      cursorBlink: true,
      allowTransparency: true,
      theme: { background: "#00000000", foreground: "#e6e6e6", cursor: "#e6e6e6", selectionBackground: "#ffffff40" },
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.open(el);
    const sub = attachShell(t);
    term.current = t;
    // Debug handle: window.__terms[id].getSelection(), .cols, .rows
    const w = window as unknown as { __terms?: Record<string, Terminal> };
    w.__terms = { ...w.__terms, [id]: t };
    const doFit = () => {
      try {
        fit.fit();
        setSize(`${t.cols}×${t.rows}`);
      } catch {
        // element not laid out yet
      }
    };
    doFit();
    // ResizeObserver sees layout size, which CSS transforms (canvas zoom) do not change.
    const ro = new ResizeObserver(doFit);
    ro.observe(el);
    return () => {
      ro.disconnect();
      sub.dispose();
      t.dispose();
      term.current = null;
    };
  }, [id]);

  useEffect(() => {
    if (editing) term.current?.focus();
    else term.current?.blur();
  }, [editing]);

  return (
    <div
      className={`flex h-full w-full flex-col overflow-hidden rounded-xl border bg-[oklch(0.13_0_0)] transition-colors ${
        editing ? "border-ring/60 shadow-overlay" : "border-border shadow-sm"
      } ${hover ? "is-drop-target" : ""}`}
    >
      <NodeResizer isVisible={selected && single && !editing} minWidth={240} minHeight={140} color="var(--sel)" handleClassName="tl-handle" lineClassName="tl-line" onResizeStart={() => record()} />
      <HiddenHandle />
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border px-3 text-xs text-muted-foreground">
        <span className="size-2.5 rounded-full bg-[#ff5f57]" />
        <span className="size-2.5 rounded-full bg-[#febc2e]" />
        <span className="size-2.5 rounded-full bg-[#28c840]" />
        <span className="ml-2">{s.title}</span>
        <span className="flex-1" />
        <span className="tabular-nums opacity-60">{size}</span>
      </div>
      <div className={`relative min-h-0 flex-1 px-2 py-1 ${editing ? "nodrag nowheel nopan" : ""}`}>
        <div ref={host} className="h-full w-full" />
        {/* Outside interact mode this layer takes the pointer, so the node drags and the wheel pans the canvas. */}
        {!editing && <div className="absolute inset-0" />}
      </div>
    </div>
  );
}
