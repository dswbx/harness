import * as TabsPrimitive from "@radix-ui/react-tabs";
import * as React from "react";
import { cn } from "../lib/utils";

/**
 * shadcn Tabs (Radix). `TabsList variant="pill"` (default) is a segmented control on a muted track;
 * `variant="line"` is a row of labels over a bottom border, the selected one underlined (sub pages).
 */
type Variant = "pill" | "line";
const VariantContext = React.createContext<Variant>("pill");

const Tabs = TabsPrimitive.Root;

function TabsList({
   className,
   variant = "pill",
   ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & { variant?: Variant }) {
   return (
      <VariantContext.Provider value={variant}>
         <TabsPrimitive.List
            data-variant={variant}
            className={cn(
               variant === "pill"
                  ? "inline-flex h-9 w-fit items-center gap-0.5 rounded-lg border bg-muted p-0.5"
                  : "flex items-center gap-5 border-b",
               className,
            )}
            {...props}
         />
      </VariantContext.Provider>
   );
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
   const variant = React.useContext(VariantContext);
   return (
      <TabsPrimitive.Trigger
         className={cn(
            "inline-flex items-center justify-center gap-1.5 text-sm font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0",
            variant === "pill"
               ? "h-full rounded-md px-3 data-[state=active]:bg-background data-[state=active]:shadow-sm dark:data-[state=active]:bg-accent"
               : "-mb-px border-b-2 border-transparent pb-2.5 data-[state=active]:border-foreground",
            className,
         )}
         {...props}
      />
   );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
   return <TabsPrimitive.Content className={cn("outline-none", className)} {...props} />;
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
