import { type CSSProperties, useLayoutEffect, useRef } from "react";

// Last double-click point, so the caret lands where the user clicked (works at any zoom,
// because caretRangeFromPoint uses screen coordinates after the CSS transform).
let lastDbl = { x: 0, y: 0, t: 0 };
window.addEventListener("dblclick", (e) => (lastDbl = { x: e.clientX, y: e.clientY, t: Date.now() }), true);

/**
 * Plain-text editor used for shape labels, text shapes and arrow labels.
 * While editing it is a contentEditable div that React does not re-render,
 * so the caret does not jump. `nodrag nopan nowheel` keep React Flow away.
 */
export function EditableText(props: {
  value: string;
  editing: boolean;
  onChange: (text: string) => void;
  className?: string;
  style?: CSSProperties;
  placeholder?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { editing, value } = props;

  // biome-ignore lint/correctness/useExhaustiveDependencies: only seed the text when editing starts
  useLayoutEffect(() => {
    const el = ref.current;
    if (!editing || !el) return;
    el.textContent = value;
    el.focus();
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
  }, [editing]);

  if (editing) {
    return (
      <div
        ref={ref}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        spellCheck={false}
        className={`nodrag nopan nowheel cursor-text outline-none ${props.className ?? ""}`}
        style={{ ...props.style, minWidth: 4, caretColor: "var(--color-foreground)" }}
        onInput={(e) => props.onChange(e.currentTarget.innerText.replace(/\n$/, ""))}
        onKeyDown={(e) => {
          // Cmd+Enter or Escape (handled globally) leave editing. Keep other keys local.
          e.stopPropagation();
        }}
      />
    );
  }
  if (!value) return props.placeholder ? <div className={`${props.className ?? ""} opacity-40`} style={props.style}>{props.placeholder}</div> : null;
  return (
    <div className={props.className} style={props.style}>
      {value}
    </div>
  );
}
