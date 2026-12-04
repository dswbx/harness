import { cn } from "@harness/ui";
import { Hourglass } from "lucide-react";
import { META_CHIP } from "./chips";

/**
 * "waits on N": the task has N open blockers (ADR 0029). `narrow`: in a narrow container (`@container` below md),
 * only the mark and N.
 */
export function WaitsOnChip({
   count,
   narrow,
   className,
}: {
   count: number;
   narrow?: boolean;
   className?: string;
}) {
   return (
      <span
         className={cn(META_CHIP, "text-amber-600 dark:text-amber-400", className)}
         title={`Waits on ${count} open ${count === 1 ? "task" : "tasks"}`}
      >
         <Hourglass className="size-2.5" />
         {narrow ? (
            <span>
               <span className="@max-md:hidden">waits on </span>
               {count}
            </span>
         ) : (
            `waits on ${count}`
         )}
      </span>
   );
}
