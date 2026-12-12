import type { CSSProperties } from "react";
import { FONT, LEADING } from "../doc/look";
import type { Run } from "../doc/schema";

const styleOfRun = (r: Run): CSSProperties => ({
   ...(r.bold ? { fontWeight: 700 } : {}),
   ...(r.italic ? { fontStyle: "italic" } : {}),
   ...(r.underline || r.strike
      ? {
           textDecorationLine: [r.underline && "underline", r.strike && "line-through"]
              .filter(Boolean)
              .join(" "),
        }
      : {}),
   ...(r.size ? { fontSize: FONT[r.size], lineHeight: LEADING } : {}),
});

/**
 * A text or label as the styled pieces its element's `runs` say (pass `runsOf(el)`: only runs that
 * match the plain text), else the plain string. Line breaks stay `\n` (the parent sets `white-space`).
 */
export function RichText({ text, runs }: { text: string; runs?: readonly Run[] }) {
   if (!runs) return <>{text}</>;
   return (
      <>
         {runs.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: runs have no id and never reorder while shown
            <span key={i} style={styleOfRun(r)}>
               {r.text}
            </span>
         ))}
      </>
   );
}
