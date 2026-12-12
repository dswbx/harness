import { cn } from "@harness/ui";
import { FONT, LEADING, strokeColor, styleOf } from "../doc/look";
import { runsOf } from "../doc/runs";
import type { CanvasElement, LabelAt, Run } from "../doc/schema";
import { EditableText } from "./EditableText";

/** Gap between an element's box and a label outside it, px. */
const GAP = 6;

/** CSS that puts a label on `at` of the element's box: outside it, or (`center`) over it. */
const PLACE: Record<LabelAt, string> = {
   left: "right-full top-1/2 -translate-y-1/2 text-right",
   right: "left-full top-1/2 -translate-y-1/2 text-left",
   top: "bottom-full left-1/2 -translate-x-1/2 text-center",
   bottom: "top-full left-1/2 -translate-x-1/2 text-center",
   center: "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center",
};
const MARGIN: Record<LabelAt, React.CSSProperties> = {
   left: { marginRight: GAP },
   right: { marginLeft: GAP },
   top: { marginBottom: GAP },
   bottom: { marginTop: GAP },
   center: {},
};

/**
 * The label of a brace or icon, beside its box (inside the element's node, which is `relative`):
 * auto width like a text (no wrapping, one line per line break). It is part of the node, so a click
 * on it selects the element and a double-click edits it. Hit test and arrow binding use the box only.
 */
export function BoxLabel({
   el,
   at,
   editing,
   onChange,
}: {
   el: Extract<CanvasElement, { type: "brace" | "icon" }>;
   at: LabelAt;
   editing: boolean;
   onChange?: (label: string, runs: readonly Run[]) => void;
}) {
   if (!editing && !el.label) return null;
   return (
      <div
         className={cn("absolute w-max", PLACE[at], !editing && "cursor-default")}
         style={MARGIN[at]}
      >
         <EditableText
            value={el.label}
            runs={runsOf(el)}
            editing={editing}
            rich={{ base: styleOf(el).size, onChange: onChange ?? (() => {}) }}
            className="font-medium whitespace-pre"
            style={{
               fontSize: FONT[styleOf(el).size],
               lineHeight: LEADING,
               color: strokeColor(styleOf(el).color),
            }}
         />
      </div>
   );
}
