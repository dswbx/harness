import { Slot } from "@radix-ui/react-slot";
import { ChevronRight } from "lucide-react";
import type * as React from "react";
import { cn } from "../lib/utils";

/** shadcn Breadcrumb: the path to the current page. `BreadcrumbLink asChild` wraps a button for in-app routes. */
function Breadcrumb(props: React.ComponentProps<"nav">) {
   return <nav aria-label="breadcrumb" {...props} />;
}

function BreadcrumbList({ className, ...props }: React.ComponentProps<"ol">) {
   return (
      <ol
         className={cn(
            "flex flex-wrap items-center gap-1.5 text-sm break-words text-muted-foreground",
            className,
         )}
         {...props}
      />
   );
}

function BreadcrumbItem({ className, ...props }: React.ComponentProps<"li">) {
   return <li className={cn("inline-flex items-center gap-1.5", className)} {...props} />;
}

function BreadcrumbLink({
   asChild,
   className,
   ...props
}: React.ComponentProps<"a"> & { asChild?: boolean }) {
   const Comp = asChild ? Slot : "a";
   return <Comp className={cn("transition-colors hover:text-foreground", className)} {...props} />;
}

function BreadcrumbPage({ className, ...props }: React.ComponentProps<"span">) {
   return (
      <span
         aria-current="page"
         className={cn("font-normal text-foreground", className)}
         {...props}
      />
   );
}

function BreadcrumbSeparator({ children, className, ...props }: React.ComponentProps<"li">) {
   return (
      <li
         role="presentation"
         aria-hidden="true"
         className={cn("[&>svg]:size-3.5", className)}
         {...props}
      >
         {children ?? <ChevronRight />}
      </li>
   );
}

export {
   Breadcrumb,
   BreadcrumbItem,
   BreadcrumbLink,
   BreadcrumbList,
   BreadcrumbPage,
   BreadcrumbSeparator,
};
