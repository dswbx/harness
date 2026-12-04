import { localDay } from "@harness/api";
import { dayDate, dueTone, FIELD_CHIP, formatDue } from "@harness/frontend-kit/tasks";
import { Button, Calendar, cn, Popover, PopoverContent, PopoverTrigger } from "@harness/ui";
import { CalendarDays } from "lucide-react";
import { useState } from "react";

/** Picks a due date in a calendar; Clear removes it. */
export function DuePicker({
   due,
   open: taskOpen,
   onChange,
}: {
   due: string | null;
   /** The task is open (not done or cancelled): an overdue date shows red. */
   open: boolean;
   onChange: (due: string | null) => void;
}) {
   const [open, setOpen] = useState(false);
   const today = localDay();
   return (
      <Popover open={open} onOpenChange={setOpen}>
         <PopoverTrigger
            className={cn(FIELD_CHIP, due === null && "text-muted-foreground")}
            aria-label={due ? `Due ${due}` : "Set due date"}
         >
            <CalendarDays className={cn("size-3", dueTone(due, today, taskOpen))} />
            <span className={dueTone(due, today, taskOpen)}>
               {due ? formatDue(due, today) : "No date"}
            </span>
         </PopoverTrigger>
         <PopoverContent className="w-auto p-0">
            <Calendar
               mode="single"
               selected={due ? dayDate(due) : undefined}
               defaultMonth={due ? dayDate(due) : undefined}
               onSelect={(d) => {
                  setOpen(false);
                  const next = d ? localDay(d) : null;
                  if (next !== due) onChange(next);
               }}
            />
            {due && (
               <div className="border-t p-1">
                  <Button
                     variant="ghost"
                     size="sm"
                     className="w-full"
                     onClick={() => {
                        setOpen(false);
                        onChange(null);
                     }}
                  >
                     Clear
                  </Button>
               </div>
            )}
         </PopoverContent>
      </Popover>
   );
}
