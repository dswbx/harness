import { isOverdue } from "@harness/api";

/** A `YYYY-MM-DD` as a local Date (midnight). */
export function dayDate(day: string): Date {
   const [y = 1970, m = 1, d = 1] = day.split("-").map(Number);
   return new Date(y, m - 1, d);
}

/** `Mon, Nov 23` (with the year when it is not this year's). */
export function formatDue(day: string, today: string): string {
   const sameYear = day.slice(0, 4) === today.slice(0, 4);
   return dayDate(day).toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
   });
}

/** Red when overdue, amber when due today (open tasks only). */
export function dueTone(due: string | null, today: string, open: boolean): string {
   if (!open || due === null) return "";
   if (isOverdue(due, today)) return "text-red-500 dark:text-red-400";
   if (due === today) return "text-amber-500 dark:text-amber-400";
   return "";
}
