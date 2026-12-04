/** A field's value as a button in the task detail (Status, Priority, Due, ...). */
export const FIELD_CHIP =
   "inline-flex h-6 max-w-full items-center gap-1.5 rounded-md bg-muted px-2 text-xs whitespace-nowrap outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent [&_svg]:shrink-0";

/** A small fact under a task row's title (due date, parent, upstream id). */
export const META_CHIP =
   "inline-flex h-5 max-w-40 items-center gap-1 rounded bg-muted px-1.5 text-[11px] text-muted-foreground [&_svg]:shrink-0";

/** A field's value as an icon button (a task row's status, a task card's priority). */
export const ICON_TRIGGER =
   "grid size-5 shrink-0 place-items-center rounded outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent";
