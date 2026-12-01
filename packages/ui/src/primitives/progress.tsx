import * as ProgressPrimitive from "@radix-ui/react-progress";
import type * as React from "react";
import { cn } from "../lib/utils";

/** shadcn Progress (Radix). `value` 0-100; `null` or missing shows a moving indeterminate bar. */
function Progress({
   className,
   value,
   ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
   const known = typeof value === "number";
   return (
      <ProgressPrimitive.Root
         value={value}
         className={cn("relative h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}
         {...props}
      >
         <ProgressPrimitive.Indicator
            className={cn(
               "h-full rounded-full bg-primary transition-transform",
               known ? "w-full" : "w-1/3 animate-pulse",
            )}
            style={known ? { transform: `translateX(-${100 - (value ?? 0)}%)` } : undefined}
         />
      </ProgressPrimitive.Root>
   );
}

export { Progress };
