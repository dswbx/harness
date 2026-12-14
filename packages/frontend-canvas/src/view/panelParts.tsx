import { ToggleGroup, ToggleGroupItem } from "@harness/ui";
import type { ReactNode } from "react";

// Parts of the style panel's rows, shared by its sections.

export const Row = ({ label, children }: { label: string; children: ReactNode }) => (
   <div className="flex flex-col gap-1">
      <div className="px-0.5 text-[11px] font-medium text-muted-foreground">{label}</div>
      {children}
   </div>
);

export function Seg<T extends string>({
   label,
   value,
   options,
   onPick,
   disabled,
}: {
   label: string;
   value: string | undefined;
   options: [T, ReactNode][];
   onPick: (v: T) => void;
   /** Shown but off (e.g. a fill while there is no shape to fill). */
   disabled?: boolean;
}) {
   return (
      <ToggleGroup
         type="single"
         aria-label={label}
         disabled={disabled}
         value={value ?? ""}
         onValueChange={(v) => {
            if (v) onPick(v as T);
         }}
         className="flex w-full rounded-lg"
      >
         {options.map(([v, text]) => (
            <ToggleGroupItem key={v} value={v} className="flex-1 rounded-md px-1.5">
               {text}
            </ToggleGroupItem>
         ))}
      </ToggleGroup>
   );
}
