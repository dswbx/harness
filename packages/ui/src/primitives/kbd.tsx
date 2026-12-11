import type * as React from "react";
import { cn } from "../lib/utils";

/** One keycap: a raised key with a thicker bottom edge. */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
   return (
      <kbd
         className={cn(
            "inline-flex h-6 min-w-6 select-none items-center justify-center rounded-md border border-b-2 border-border bg-muted px-1.5 font-sans text-xs font-medium text-foreground shadow-xs",
            className,
         )}
         {...props}
      />
   );
}

/** A row of keycaps, one per key (e.g. `["⌥", "Space"]`). */
function KbdGroup({
   keys,
   className,
   ...props
}: { keys: readonly string[] } & React.ComponentProps<"span">) {
   return (
      <span className={cn("inline-flex items-center gap-1", className)} {...props}>
         {keys.map((k, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: keys are shown in order and may repeat.
            <Kbd key={i}>{k}</Kbd>
         ))}
      </span>
   );
}

export { Kbd, KbdGroup };
