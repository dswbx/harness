import type { ReactNode } from "react";
import { type ArrowShape, type ColorName, COLORS, type Shape } from "../doc";
import { applyStyle, deleteSelection, duplicate, reorder, useStore } from "../store";

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-col gap-1">
    <div className="px-0.5 text-[11px] uppercase tracking-wide text-muted-foreground/70">{label}</div>
    <div className="flex flex-wrap gap-1">{children}</div>
  </div>
);

function Seg<T extends string>({ value, options, onPick }: { value: string | undefined; options: [T, ReactNode][]; onPick: (v: T) => void }) {
  return (
    <div className="flex w-full gap-0.5 rounded-lg bg-muted p-0.5">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          onClick={() => onPick(v)}
          className={`flex-1 rounded-md px-1.5 py-1 text-xs ${value === v ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Common value across the selection, or undefined when mixed. */
function common<K extends string>(shapes: Shape[], key: K): string | undefined {
  const vals = new Set(shapes.filter((s) => key in s).map((s) => (s as Record<string, unknown>)[key] as string));
  return vals.size === 1 ? [...vals][0] : undefined;
}

export function StylePanel() {
  const selection = useStore((s) => s.selection);
  const doc = useStore((s) => s.doc);
  const style = useStore((s) => s.style);
  const shapes = doc.shapes.filter((s) => selection.includes(s.id));
  const types = new Set(shapes.map((s) => s.type));
  const none = shapes.length === 0;
  const pick = (key: string) => (none ? (style as Record<string, string>)[key] : common(shapes, key));
  const has = (...t: Shape["type"][]) => none || t.some((x) => types.has(x));
  const arrows = shapes.filter((s): s is ArrowShape => s.type === "arrow");
  const onlyBoxes = !none && !has("rect", "ellipse", "text", "arrow");

  return (
    <div className="panel pointer-events-auto absolute right-3 top-3 flex w-52 flex-col gap-3 p-3">
      <div className="text-xs text-muted-foreground">{none ? "Defaults for new shapes" : `${shapes.length} selected`}</div>
      {!onlyBoxes && (
        <Row label="Color">
          <div className="grid grid-cols-5 gap-1">
            {(Object.keys(COLORS) as ColorName[]).map((c) => (
              <button
                key={c}
                type="button"
                title={c}
                onClick={() => applyStyle({ color: c })}
                className={`grid size-8 place-items-center rounded-md hover:bg-accent ${pick("color") === c ? "bg-accent" : ""}`}
              >
                <span className="size-4 rounded-full" style={{ background: COLORS[c].stroke }} />
              </button>
            ))}
          </div>
        </Row>
      )}
      {has("rect", "ellipse") && (
        <Row label="Fill">
          <Seg value={pick("fill")} options={[["none", "None"], ["semi", "Semi"], ["solid", "Solid"]]} onPick={(fill) => applyStyle({ fill })} />
        </Row>
      )}
      {has("rect", "ellipse", "arrow") && (
        <Row label="Stroke">
          <Seg value={pick("strokeWidth")} options={[["s", "S"], ["m", "M"], ["l", "L"], ["xl", "XL"]]} onPick={(strokeWidth) => applyStyle({ strokeWidth })} />
        </Row>
      )}
      {has("rect", "ellipse", "text") && (
        <Row label="Font size">
          <Seg value={pick("size")} options={[["s", "S"], ["m", "M"], ["l", "L"], ["xl", "XL"]]} onPick={(size) => applyStyle({ size })} />
        </Row>
      )}
      {has("text") && (
        <>
          <Row label="Weight">
            <Seg value={pick("weight")} options={[["normal", "Regular"], ["bold", <b key="b">Bold</b>]]} onPick={(weight) => applyStyle({ weight })} />
          </Row>
          <Row label="Align">
            <Seg value={pick("align")} options={[["start", "Left"], ["middle", "Center"], ["end", "Right"]]} onPick={(align) => applyStyle({ align })} />
          </Row>
        </>
      )}
      {arrows.length > 0 && (
        <>
          <Row label="Arrow">
            <Seg
              value={arrows.every((a) => a.bend === 0) ? "straight" : arrows.every((a) => a.bend !== 0) ? "curved" : undefined}
              options={[["straight", "Straight"], ["curved", "Curved"]]}
              onPick={(v) => applyStyle({ bend: v === "straight" ? 0 : 60 })}
            />
          </Row>
          <Row label="Heads">
            <Seg value={common(arrows, "head") as ArrowShape["head"]} options={[["none", "—"], ["end", "→"], ["both", "↔"]]} onPick={(head) => applyStyle({ head })} />
          </Row>
        </>
      )}
      {!none && (
        <Row label="Actions">
          <div className="grid w-full grid-cols-2 gap-1 text-xs">
            {(
              [
                ["To front ]", () => reorder("front")],
                ["To back [", () => reorder("back")],
                ["Duplicate ⌘D", duplicate],
                ["Delete ⌫", deleteSelection],
              ] as const
            ).map(([label, fn]) => (
              <button key={label} type="button" onClick={() => fn()} className="rounded-md bg-muted px-2 py-1.5 text-muted-foreground hover:bg-accent hover:text-foreground">
                {label}
              </button>
            ))}
          </div>
        </Row>
      )}
    </div>
  );
}
