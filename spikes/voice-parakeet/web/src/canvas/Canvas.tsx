import { useEffect, useRef, useState } from "react";
import { nowMs, record } from "../actions/recorder";
import {
  canvasStore,
  COLORS,
  colorSelected,
  deleteSelected,
  editLabel,
  elTarget,
  moveEls,
  setSelection,
  type El,
} from "./store";

const FILL: Record<string, string> = {
  slate: "bg-slate-600/60 border-slate-400",
  blue: "bg-blue-600/50 border-blue-400",
  green: "bg-green-600/50 border-green-400",
  amber: "bg-amber-600/50 border-amber-400",
  red: "bg-red-600/50 border-red-400",
};
const SWATCH: Record<string, string> = {
  slate: "bg-slate-400",
  blue: "bg-blue-400",
  green: "bg-green-400",
  amber: "bg-amber-400",
  red: "bg-red-400",
};

type Drag = {
  startX: number;
  startY: number;
  startMs: number | null;
  origins: Record<string, { x: number; y: number }>;
  moved: boolean;
};

export function Canvas() {
  const { els, selected } = canvasStore.use();
  const [editing, setEditing] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const hover = useRef<{ id: string; timer: ReturnType<typeof setTimeout>; tMs: number | null } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea")) return;
      if (e.key === "Delete" || e.key === "Backspace") deleteSelected();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const clearHover = () => {
    if (hover.current) clearTimeout(hover.current.timer);
    hover.current = null;
  };

  const onDown = (e: React.PointerEvent, el: El) => {
    if (editing === el.id) return;
    e.stopPropagation();
    clearHover();
    const sel = canvasStore.get().selected;
    let next = sel;
    if (e.shiftKey) next = sel.includes(el.id) ? sel.filter((i) => i !== el.id) : [...sel, el.id];
    else if (!sel.includes(el.id)) next = [el.id];
    setSelection(next);
    if (!next.includes(el.id)) return;
    const origins: Drag["origins"] = {};
    for (const x of canvasStore.get().els)
      if (next.includes(x.id)) origins[x.id] = { x: x.x, y: x.y };
    drag.current = { startX: e.clientX, startY: e.clientY, startMs: nowMs(), origins, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    const pos: Record<string, { x: number; y: number }> = {};
    for (const [id, o] of Object.entries(d.origins)) pos[id] = { x: o.x + dx, y: o.y + dy };
    moveEls(pos);
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !d.moved) return;
    const endMs = nowMs() ?? undefined;
    for (const e of canvasStore.get().els) {
      const o = d.origins[e.id];
      if (!o) continue;
      record(
        "el.move",
        elTarget(e),
        { fromX: o.x, fromY: o.y, toX: e.x, toY: e.y },
        { tMs: d.startMs, endMs },
      );
    }
  };

  const onEnter = (el: El) => {
    clearHover();
    const tMs = nowMs();
    const timer = setTimeout(() => {
      const cur = canvasStore.get().els.find((x) => x.id === el.id);
      if (cur) record("el.hover", elTarget(cur), { dwellMs: 400 }, { tMs });
    }, 400);
    hover.current = { id: el.id, timer, tMs };
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="text-xs text-muted-foreground">Color</span>
        {COLORS.map((c) => (
          <button
            key={c}
            title={c}
            disabled={!selected.length}
            onClick={() => colorSelected(c)}
            className={`h-5 w-5 rounded-full ${SWATCH[c]} ${selected.length ? "" : "opacity-30"}`}
          />
        ))}
        <button
          disabled={!selected.length}
          onClick={deleteSelected}
          className="ml-auto rounded border px-2 py-0.5 text-xs disabled:opacity-30"
        >
          Delete
        </button>
      </div>
      <div
        className="relative flex-1 overflow-hidden bg-[radial-gradient(circle,#ffffff14_1px,transparent_1px)] [background-size:20px_20px]"
        onPointerDown={() => {
          setSelection([]);
          setEditing(null);
        }}
      >
        {els.map((el) => {
          const isSel = selected.includes(el.id);
          return (
            <div
              key={el.id}
              data-el={el.id}
              onPointerDown={(e) => onDown(e, el)}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerEnter={() => onEnter(el)}
              onPointerLeave={clearHover}
              onDoubleClick={() => setEditing(el.id)}
              style={{ left: el.x, top: el.y, width: el.w, height: el.h }}
              className={`absolute flex select-none items-center justify-center text-sm ${
                el.type === "text" ? "" : `rounded border ${FILL[el.color]}`
              } ${el.type === "note" ? "italic" : ""} ${isSel ? "outline-2 outline-blue-400" : ""}`}
            >
              {editing === el.id ? (
                <EditInput el={el} onDone={() => setEditing(null)} />
              ) : (
                <span className="px-1 text-center">{el.label}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function EditInput({ el, onDone }: { el: El; onDone: () => void }) {
  const [v, setV] = useState(el.label);
  const done = useRef(false);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) editLabel(el.id, v.trim() || el.label);
    onDone();
  };
  return (
    <input
      autoFocus
      value={v}
      onChange={(e) => setV(e.target.value)}
      onFocus={(e) => e.target.select()}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
      className="w-11/12 rounded bg-black/50 px-1 text-center text-sm outline-none"
    />
  );
}
