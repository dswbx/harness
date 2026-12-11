export type ActionKind =
  | "panel.open"
  | "row.select"
  | "text.select"
  | "message.select"
  | "el.select"
  | "el.deselect"
  | "el.move"
  | "el.edit"
  | "el.color"
  | "el.delete"
  | "el.hover";

export type Target = { id: string; label: string; type: string };

export type Action = {
  tMs: number;
  endMs?: number;
  kind: ActionKind;
  target: Target;
  detail: Record<string, string | number>;
};
