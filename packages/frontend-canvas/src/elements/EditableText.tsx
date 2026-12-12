import { cn } from "@harness/ui";
import { type CSSProperties, useLayoutEffect, useRef } from "react";
import type { Run } from "../doc/schema";
import { RichText } from "./RichText";

// The last double-click, so the caret lands where the user clicked. `caretRangeFromPoint` takes
// screen coordinates after React Flow's CSS transform, so this works at any zoom.
let lastDbl = { x: 0, y: 0, t: 0 };
let listening = false;
function trackDoubleClicks() {
   if (listening) return;
   listening = true;
   window.addEventListener(
      "dblclick",
      (e) => {
         lastDbl = { x: e.clientX, y: e.clientY, t: Date.now() };
      },
      true,
   );
}

/**
 * Text for shape labels, text elements and arrow labels (styled by `runs` when not editing). While editing it is a
 * plain-text contentEditable div that React does not re-render (the text is set once when editing starts), so
 * the caret does not jump. `nodrag nopan nowheel` keep React Flow out while editing.
 */
export function EditableText(props: {
   value: string;
   /** The element's valid runs (`runsOf`), drawn while not editing. */
   runs?: readonly Run[];
   editing: boolean;
   onChange: (text: string) => void;
   className?: string;
   style?: CSSProperties;
}) {
   const ref = useRef<HTMLDivElement>(null);
   const { editing, value } = props;
   trackDoubleClicks();

   // biome-ignore lint/correctness/useExhaustiveDependencies: the text is set only when editing starts
   useLayoutEffect(() => {
      const el = ref.current;
      if (!editing || !el) return;
      el.textContent = value;
      const start = () => {
         el.focus({ preventScroll: true });
         let range = document.createRange();
         range.selectNodeContents(el);
         if (Date.now() - lastDbl.t < 600) {
            const hit = document.caretRangeFromPoint?.(lastDbl.x, lastDbl.y);
            if (hit && el.contains(hit.startContainer)) range = hit;
            else range.collapse(false);
         }
         const sel = window.getSelection();
         sel?.removeAllRanges();
         sel?.addRange(range);
         return document.activeElement === el;
      };
      // A new element is hidden until React Flow measured it, and a hidden one takes no focus:
      // try again each frame (a few seconds at most: frames are slow in a background window).
      const until = Date.now() + 5000;
      let raf = 0;
      const retry = () => {
         if (start() || Date.now() > until) return;
         raf = requestAnimationFrame(retry);
      };
      retry();
      return () => cancelAnimationFrame(raf);
   }, [editing]);

   if (editing)
      return (
         <div
            ref={ref}
            contentEditable="plaintext-only"
            suppressContentEditableWarning
            spellCheck={false}
            className={cn(
               "nodrag nopan nowheel cursor-text select-text outline-none",
               props.className,
            )}
            style={{ ...props.style, minWidth: 4, caretColor: "var(--foreground)" }}
            // innerText, not textContent: it gives the line breaks a <br> makes.
            // biome-ignore lint/performance/useDomNodeTextContent: see above
            onInput={(e) => props.onChange(e.currentTarget.innerText.replace(/\n$/, ""))}
            // Keys stay in the text; Escape and Cmd+Enter (the board's capture listener) leave it.
            onKeyDown={(e) => e.stopPropagation()}
         />
      );
   if (!value) return null;
   return (
      <div className={props.className} style={props.style}>
         <RichText text={value} runs={props.runs} />
      </div>
   );
}
