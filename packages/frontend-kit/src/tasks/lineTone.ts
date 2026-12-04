import type { TaskDepKind, TaskStatus, TaskSummary } from "@harness/api";
import { COLORED_STATUSES, STATUS_COLOR } from "./StatusMenu";

/**
 * A dependency line's color (the Graph view, the canvas board): the status color of its `from` task (the one
 * waited on), `gray` for a status without a color, `parent` for parent lines (the border color).
 */
export type LineTone = TaskStatus | "gray" | "parent";

/** Every tone, for one arrowhead marker per tone. */
export const LINE_TONES: readonly LineTone[] = ["gray", "parent", ...COLORED_STATUSES];

/** The tone of a line of `kind` from task `from` (missing: gray). */
export function lineTone(
   kind: TaskDepKind | "parent",
   from: Pick<TaskSummary, "status"> | undefined,
): LineTone {
   if (kind === "parent") return "parent";
   return from && COLORED_STATUSES.includes(from.status) ? from.status : "gray";
}

/** At rest a status color is mixed toward the gray, in oklab so the hue stays (oklch turns it). */
const REST = "color-mix(in oklab, currentColor 55%, var(--muted-foreground))";

/**
 * Class (sets `color`) and paint for a tone, at rest or `lit` (hovered, selected): a status color paints
 * `currentColor`, mixed down at rest. Without `paint`, paint `currentColor`.
 */
export function toneStyle(tone: LineTone, lit: boolean): { className: string; paint?: string } {
   if (tone === "gray") return { className: lit ? "text-foreground" : "text-muted-foreground/70" };
   if (tone === "parent") return { className: lit ? "text-muted-foreground" : "text-border" };
   return { className: STATUS_COLOR[tone], paint: lit ? undefined : REST };
}
