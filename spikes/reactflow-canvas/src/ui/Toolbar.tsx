import type { ReactNode } from "react";
import { redo, setTool, type Tool, undo, useStore } from "../store";

const I = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);

export const ICONS: Record<Tool | "undo" | "redo", ReactNode> = {
  select: (
    <I>
      <path d="M5 3l14 8-6 2-3 6z" />
    </I>
  ),
  hand: (
    <I>
      <path d="M8 13V5.5a1.5 1.5 0 013 0V12m0-1V4.5a1.5 1.5 0 013 0V12m0-6.5a1.5 1.5 0 013 0V15a6 6 0 01-6 6h-1a6 6 0 01-5-2.7L4.3 14a1.5 1.5 0 012.5-1.6L8 14" />
    </I>
  ),
  rect: (
    <I>
      <rect x="4" y="5" width="16" height="14" rx="2" />
    </I>
  ),
  ellipse: (
    <I>
      <ellipse cx="12" cy="12" rx="8.5" ry="7" />
    </I>
  ),
  text: (
    <I>
      <path d="M5 6V4h14v2M12 4v16M9 20h6" />
    </I>
  ),
  arrow: (
    <I>
      <path d="M5 19L19 5M10 5h9v9" />
    </I>
  ),
  markdown: (
    <I>
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="M7 15V9l2.5 3L12 9v6M16 9v6m-2-2l2 2 2-2" />
    </I>
  ),
  terminal: (
    <I>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M7 9l3 3-3 3M12 15h5" />
    </I>
  ),
  area: (
    <I>
      <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" />
      <circle cx="12" cy="12" r="2" />
    </I>
  ),
  undo: (
    <I>
      <path d="M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3" />
    </I>
  ),
  redo: (
    <I>
      <path d="M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3" />
    </I>
  ),
};

const TOOLS: [Tool, string, string][] = [
  ["select", "Select", "V"],
  ["hand", "Hand", "H"],
  ["rect", "Rectangle", "R"],
  ["ellipse", "Ellipse", "O"],
  ["text", "Text", "T"],
  ["arrow", "Arrow", "A"],
  ["markdown", "Markdown box", "M"],
  ["terminal", "Terminal", "K"],
  ["area", "Select area (logs ids)", "L"],
];

export const Btn = (p: { active?: boolean; title: string; onClick: () => void; children: ReactNode; disabled?: boolean }) => (
  <button
    type="button"
    title={p.title}
    disabled={p.disabled}
    onClick={p.onClick}
    className={`grid size-9 place-items-center rounded-lg transition-colors disabled:opacity-30 ${
      p.active ? "bg-[var(--sel)] text-white" : "text-muted-foreground hover:bg-accent hover:text-foreground"
    }`}
  >
    {p.children}
  </button>
);

export function Toolbar() {
  const tool = useStore((s) => s.tool);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  return (
    <div className="panel pointer-events-auto absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-0.5 p-1">
      {TOOLS.map(([t, label, key], i) => (
        <span key={t} className="flex items-center">
          {(i === 2 || i === 6 || i === 8) && <span className="mx-1 h-6 w-px bg-border" />}
          <Btn active={tool === t} title={`${label} (${key})`} onClick={() => setTool(t)}>
            {ICONS[t]}
          </Btn>
        </span>
      ))}
      <span className="mx-1 h-6 w-px bg-border" />
      <Btn title="Undo (⌘Z)" onClick={undo} disabled={!canUndo}>
        {ICONS.undo}
      </Btn>
      <Btn title="Redo (⌘⇧Z)" onClick={redo} disabled={!canRedo}>
        {ICONS.redo}
      </Btn>
    </div>
  );
}
