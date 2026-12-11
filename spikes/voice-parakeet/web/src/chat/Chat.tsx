import { useEffect, useRef, useState } from "react";
import { record, recordMessageSelect } from "../actions/recorder";
import { MESSAGES, PANELS, PARAGRAPHS, ROWS, type Panel } from "./data";

export function Chat() {
  const [panel, setPanel] = useState<Panel>("Changes");
  const [row, setRow] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // Debounced text selection (300 ms). Reports where the text is.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handler = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim();
        if (!sel || sel.isCollapsed || !text || !root.current) return;
        const node = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
        if (!node || !root.current.contains(node)) return;
        const m = node.closest<HTMLElement>("[data-msg]");
        if (m) {
          const label = m.dataset.label!;
          recordMessageSelect({ id: m.dataset.msg!, label, type: "message" }, text, text === label.trim());
          return;
        }
        const p = node.closest<HTMLElement>("[data-para]");
        if (p) record("text.select", { id: `para:${p.dataset.para}`, label: p.dataset.para!, type: "paragraph" }, { text });
      }, 300);
    };
    document.addEventListener("selectionchange", handler);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", handler);
    };
  }, []);

  return (
    <div ref={root} className="flex h-full flex-col">
      <div className="flex border-b">
        {PANELS.map((p) => (
          <button
            key={p}
            onClick={() => {
              if (p === panel) return;
              setPanel(p);
              setRow(null);
              record("panel.open", { id: `panel:${p}`, label: p, type: "panel" });
            }}
            className={`px-4 py-2 text-sm ${p === panel ? "border-b-2 border-blue-400" : "text-muted-foreground"}`}
          >
            {p}
          </button>
        ))}
      </div>
      <div className="border-b p-3">
        <ul className="mb-3 space-y-1">
          {ROWS[panel].map((r) => (
            <li
              key={r.id}
              onClick={() => {
                setRow(r.id);
                record("row.select", { id: r.id, label: r.label, type: "row" });
              }}
              className={`cursor-pointer rounded px-2 py-1 ${row === r.id ? "bg-blue-500/30" : "hover:bg-muted"}`}
            >
              {r.label}
            </li>
          ))}
        </ul>
        <p data-para={panel} className="text-sm text-muted-foreground">
          {PARAGRAPHS[panel]}
        </p>
      </div>
      <div className="flex-1 space-y-2 overflow-auto p-3">
        {MESSAGES.map((m, i) => (
          <div
            key={m.id}
            data-msg={m.id}
            data-label={m.label}
            onClick={() => {
              if (!window.getSelection()?.isCollapsed) return;
              setMsg(m.id);
              recordMessageSelect({ id: m.id, label: m.label, type: "message" });
            }}
            className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
              i % 2 ? "ml-auto bg-muted" : "bg-card"
            } ${msg === m.id ? "outline outline-blue-400" : ""}`}
          >
            {m.label}
          </div>
        ))}
      </div>
    </div>
  );
}
