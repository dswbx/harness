import type { SlashCommand } from "@harness/api";
import { Tooltip } from "@harness/ui";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useEffect, useRef, useState } from "react";

const HIGHLIGHT = "prompt-command";
// One Highlight for every prompt box (Main and Side Thread); each adds and removes its own ranges.
const commandRanges = typeof Highlight === "undefined" ? null : new Highlight();

/**
 * Colors each `/name` of `commands` (after the start or whitespace, then whitespace or the end) with a CSS Custom
 * Highlight, so the editor content stays plain text. On hover, a tint behind it (the scroller is `isolate`, so
 * `-z-10` stays above the card) and its description.
 */
export function CommandToken({ commands }: { commands: SlashCommand[] }) {
   const [editor] = useLexicalComposerContext();
   const ranges = useRef<{ range: Range; command: SlashCommand }[]>([]);
   const [hit, setHit] = useState<{
      command: SlashCommand;
      box: { left: number; top: number; width: number; height: number };
   } | null>(null);

   useEffect(() => {
      const root = editor.getRootElement();
      const byName = new Map(commands.map((c) => [c.name, c]));
      const drop = () => {
         for (const r of ranges.current) commandRanges?.delete(r.range);
         ranges.current = [];
      };
      const update = () => {
         drop();
         if (!root) return;
         const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
         for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            const t = n as Text;
            for (const m of t.data.matchAll(/(?:^|\s)\/(\S+)(?=\s|$)/g)) {
               const command = byName.get(m[1]!);
               if (!command) continue;
               const start = m.index + m[0].length - m[1]!.length - 1;
               const range = document.createRange();
               range.setStart(t, start);
               range.setEnd(t, start + m[1]!.length + 1);
               ranges.current.push({ range, command });
               commandRanges?.add(range);
            }
         }
      };
      const hover = (e: MouseEvent) => {
         const parent = root?.offsetParent;
         const over = ranges.current.find(({ range }) => {
            const r = range.getBoundingClientRect();
            return (
               e.clientX >= r.left &&
               e.clientX <= r.right &&
               e.clientY >= r.top &&
               e.clientY <= r.bottom
            );
         });
         if (!over || !parent) return setHit(null);
         const r = over.range.getBoundingClientRect();
         const p = parent.getBoundingClientRect();
         setHit({
            command: over.command,
            box: {
               left: r.left - p.left + parent.scrollLeft - 2,
               top: r.top - p.top + parent.scrollTop,
               width: r.width + 4,
               height: r.height,
            },
         });
      };
      const leave = () => setHit(null);
      if (commandRanges && typeof CSS !== "undefined" && CSS.highlights)
         CSS.highlights.set(HIGHLIGHT, commandRanges);
      update();
      const off = editor.registerUpdateListener(update);
      root?.addEventListener("mousemove", hover);
      root?.addEventListener("mouseleave", leave);
      return () => {
         off();
         root?.removeEventListener("mousemove", hover);
         root?.removeEventListener("mouseleave", leave);
         drop();
         setHit(null);
      };
   }, [editor, commands]);

   if (!hit) return null;
   const tint = (
      <div
         aria-hidden
         className="pointer-events-none absolute -z-10 rounded bg-accent"
         style={hit.box}
      />
   );
   if (!hit.command.description) return tint;
   return (
      <Tooltip
         open
         side="top"
         align="start"
         className="max-w-80 text-sm"
         content={
            <>
               <div className="text-muted-foreground">/{hit.command.name}</div>
               {hit.command.description}
            </>
         }
      >
         {tint}
      </Tooltip>
   );
}
