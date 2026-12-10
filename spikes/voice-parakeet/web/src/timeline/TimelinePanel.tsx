import type { ActionKind } from "../actions/types";
import { describeAction, fmtTime } from "./markdown";
import type { TimelineItem } from "./merge";

const COLOR: Record<string, string> = {
  panel: "bg-purple-500/30 text-purple-200",
  row: "bg-cyan-500/30 text-cyan-200",
  text: "bg-pink-500/30 text-pink-200",
  message: "bg-pink-500/30 text-pink-200",
  select: "bg-blue-500/30 text-blue-200",
  deselect: "bg-slate-500/30 text-slate-300",
  move: "bg-green-500/30 text-green-200",
  edit: "bg-amber-500/30 text-amber-200",
  color: "bg-orange-500/30 text-orange-200",
  delete: "bg-red-500/30 text-red-200",
  hover: "bg-teal-500/30 text-teal-200",
};
const chipColor = (k: ActionKind) => COLOR[k.split(".")[1]] ?? COLOR[k.split(".")[0]];

export function TimelinePanel({ items }: { items: TimelineItem[] }) {
  return (
    <div className="h-full overflow-auto p-3 text-sm leading-8">
      {!items.length && <span className="text-muted-foreground">Empty.</span>}
      {items.map((it, i) =>
        it.type === "word" ? (
          <span
            key={i}
            title={`${fmtTime(it.word.startMs)} - ${fmtTime(it.word.endMs)} (${Math.round(it.word.startMs)} ms)`}
            className={`mr-1 cursor-default rounded px-0.5 hover:bg-muted ${it.partial ? "text-muted-foreground" : ""}`}
          >
            {it.word.w}
          </span>
        ) : (
          <span
            key={i}
            title={`${fmtTime(it.action.tMs)} (${Math.round(it.action.tMs)} ms)`}
            className={`mx-1 inline-block rounded px-1.5 py-0.5 text-xs leading-normal ${chipColor(it.action.kind)}`}
          >
            {describeAction(it.action)}
          </span>
        ),
      )}
    </div>
  );
}
