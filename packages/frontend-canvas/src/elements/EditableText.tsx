import { cn } from "@harness/ui";
import { type CSSProperties, useLayoutEffect, useRef } from "react";
import type { Size } from "../doc/look";
import type { Run } from "../doc/schema";
import { caretStart, retryEachFrame, trackDoubleClicks } from "./caret";
import { RichEditor } from "./RichEditor";
import { RichText } from "./RichText";

/** The rich editor's settings: with them an element's text is edited as runs (Lexical). */
export type RichEdit = {
   /** The element's own size, for text without a size of its own; none: unknown (an arrow label). */
   base?: Size;
   /** The element's weight is bold: shown on every run (a `text` element's `weight`). */
   bold?: boolean;
   /** The text and runs (covering all of it) after each change. */
   onChange: (text: string, runs: readonly Run[]) => void;
};

/**
 * Text for shape labels, text elements and arrow labels (styled by `runs` when not editing). While
 * editing it is the rich editor with `rich` (`RichEditor`), else a plain-text contentEditable div
 * that React does not re-render (the text is set once when editing starts), so the caret does not
 * jump. `nodrag nopan nowheel` keep React Flow out while editing.
 */
export function EditableText(props: {
   value: string;
   /** The element's valid runs (`runsOf`), drawn while not editing. */
   runs?: readonly Run[];
   editing: boolean;
   /** Plain editing (a frame's name). */
   onChange?: (text: string) => void;
   rich?: RichEdit;
   className?: string;
   style?: CSSProperties;
}) {
   trackDoubleClicks();
   if (props.editing && props.rich)
      return (
         <RichEditor
            value={props.value}
            runs={props.runs}
            rich={props.rich}
            className={props.className}
            style={props.style}
         />
      );
   if (props.editing && props.onChange)
      return (
         <PlainEditable
            value={props.value}
            onChange={props.onChange}
            className={props.className}
            style={props.style}
         />
      );
   if (!props.value) return null;
   return (
      <div className={props.className} style={props.style}>
         <RichText text={props.value} runs={props.runs} />
      </div>
   );
}

function PlainEditable(props: {
   value: string;
   onChange: (text: string) => void;
   className?: string;
   style?: CSSProperties;
}) {
   const ref = useRef<HTMLDivElement>(null);
   // biome-ignore lint/correctness/useExhaustiveDependencies: the text is set only when editing starts
   useLayoutEffect(() => {
      const el = ref.current;
      if (!el) return;
      el.textContent = props.value;
      return retryEachFrame(() => {
         el.focus({ preventScroll: true });
         const where = caretStart(el);
         const range = document.createRange();
         if (where === "all" || where === "end") {
            range.selectNodeContents(el);
            if (where === "end") range.collapse(false);
         }
         const sel = window.getSelection();
         sel?.removeAllRanges();
         sel?.addRange(where === "all" || where === "end" ? range : where);
         return document.activeElement === el;
      });
   }, []);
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
}
