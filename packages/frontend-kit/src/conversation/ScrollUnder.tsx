import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/**
 * A message list that scrolls under its bottom bar (the prompt box), which fades the content out
 * above it so wide artifacts never show around its corners. `children` gets the bar's height, to
 * keep as space at the end of the list. `docked`: the bar sits under the list instead (an opaque
 * footer, e.g. a `PromptBox` `tray`): no fade, no space to keep.
 */
export function ScrollUnder({
   bottom,
   children,
   docked = false,
}: {
   bottom: ReactNode;
   children: (inset: number) => ReactNode;
   docked?: boolean;
}) {
   const bar = useRef<HTMLDivElement>(null);
   const [inset, setInset] = useState(0);
   useLayoutEffect(() => {
      const el = bar.current;
      if (!el) return;
      // Rendered now, before this frame is painted: the bar grows when the Session's log is here (its
      // options show), and a frame later the end of the list sat under it, then moved up.
      const ro = new ResizeObserver(() => flushSync(() => setInset(el.offsetHeight)));
      ro.observe(el);
      return () => ro.disconnect();
   }, []);
   if (docked)
      return (
         <div className="relative flex min-h-0 flex-1 flex-col">
            <div className="relative flex min-h-0 flex-1 flex-col">{children(0)}</div>
            <div className="shrink-0">{bottom}</div>
         </div>
      );
   return (
      <div className="relative flex min-h-0 flex-1 flex-col">
         {children(inset)}
         <div
            ref={bar}
            className="pointer-events-none absolute inset-x-0 bottom-0 bg-[linear-gradient(to_bottom,transparent,var(--background)_2rem)] pt-8"
         >
            <div className="pointer-events-auto">{bottom}</div>
         </div>
      </div>
   );
}
