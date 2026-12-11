// How a Linear issue's workflow state and priority show: state icons as Linear draws them, priority bars.
import type { LinearState } from "@harness/api";
import { cn } from "@harness/ui";

/** Which icon a state gets. `review`: a started state named like "In Review". */
export type IssueStateKind =
   | "triage"
   | "backlog"
   | "unstarted"
   | "started"
   | "review"
   | "completed"
   | "canceled";

export type IssueStateVisual = {
   kind: IssueStateKind;
   /** Text color of the icon. */
   fg: string;
   /** Background at 20% of the state color, on hover and focus (chips). */
   hoverBg: string;
   /** The same background, always on (a prompt chip next to the caret). */
   activeBg: string;
};

// Tailwind sees each class written out in full.
const gray = {
   fg: "text-muted-foreground",
   hoverBg: "hover:bg-zinc-500/20 focus-visible:bg-zinc-500/20",
   activeBg: "bg-zinc-500/20",
};
const TONES: Record<IssueStateKind, Omit<IssueStateVisual, "kind">> = {
   triage: {
      fg: "text-orange-500 dark:text-orange-400",
      hoverBg: "hover:bg-orange-500/20 focus-visible:bg-orange-500/20",
      activeBg: "bg-orange-500/20",
   },
   backlog: gray,
   unstarted: gray,
   started: {
      fg: "text-yellow-500 dark:text-yellow-400",
      hoverBg: "hover:bg-yellow-500/20 focus-visible:bg-yellow-500/20",
      activeBg: "bg-yellow-500/20",
   },
   review: {
      fg: "text-emerald-600 dark:text-emerald-400",
      hoverBg: "hover:bg-emerald-500/20 focus-visible:bg-emerald-500/20",
      activeBg: "bg-emerald-500/20",
   },
   completed: {
      fg: "text-indigo-500 dark:text-violet-400",
      hoverBg: "hover:bg-indigo-500/20 focus-visible:bg-indigo-500/20",
      activeBg: "bg-indigo-500/20",
   },
   canceled: gray,
};

/** The icon kind of a state: by its type; a started state named like "In Review" is `review`; a type Linear adds later reads as unstarted. */
export function issueStateKind(state: Pick<LinearState, "name" | "type">): IssueStateKind {
   switch (state.type) {
      case "triage":
      case "backlog":
      case "unstarted":
      case "completed":
      case "canceled":
         return state.type;
      case "started":
         return /review/i.test(state.name) ? "review" : "started";
      default:
         return "unstarted";
   }
}

export function issueStateVisual(state: Pick<LinearState, "name" | "type">): IssueStateVisual {
   const kind = issueStateKind(state);
   return { kind, ...TONES[kind] };
}

/** A 14×14 state icon in `currentColor` (give it a text color, e.g. `issueStateVisual(s).fg`). */
export function IssueStateIcon({
   kind,
   className,
   label,
}: {
   kind: IssueStateKind;
   className?: string;
   /** Accessible name; without one the icon is hidden from screen readers. */
   label?: string;
}) {
   const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
   return (
      <svg viewBox="0 0 14 14" fill="none" className={cn("shrink-0", className)} {...a11y}>
         {kind === "backlog" && (
            <circle
               cx="7"
               cy="7"
               r="5.75"
               stroke="currentColor"
               strokeWidth="1.5"
               strokeDasharray="2.2 1.8"
            />
         )}
         {kind === "unstarted" && (
            <circle cx="7" cy="7" r="5.75" stroke="currentColor" strokeWidth="1.5" />
         )}
         {kind === "triage" && (
            <>
               <circle cx="7" cy="7" r="5.75" stroke="currentColor" strokeWidth="1.5" />
               <circle cx="7" cy="7" r="2" fill="currentColor" />
            </>
         )}
         {(kind === "started" || kind === "review") && (
            <>
               <circle cx="7" cy="7" r="5.75" stroke="currentColor" strokeWidth="1.5" />
               {/* Half (started) or three quarters (review) of the inner disc. */}
               <path
                  d={
                     kind === "started"
                        ? "M7 3.5 A3.5 3.5 0 0 1 7 10.5 Z"
                        : "M7 3.5 A3.5 3.5 0 1 1 3.5 7 L7 7 Z"
                  }
                  fill="currentColor"
               />
            </>
         )}
         {kind === "completed" && (
            <>
               <circle cx="7" cy="7" r="6.5" fill="currentColor" />
               <path
                  d="M4.3 7.2 6.2 9 9.8 5.2"
                  stroke="var(--background, #fff)"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
               />
            </>
         )}
         {kind === "canceled" && (
            <>
               <circle cx="7" cy="7" r="6.5" fill="currentColor" />
               <path
                  d="M5 5l4 4M9 5l-4 4"
                  stroke="var(--background, #fff)"
                  strokeWidth="1.5"
                  strokeLinecap="round"
               />
            </>
         )}
      </svg>
   );
}

/**
 * Linear's priority mark: three bars filled by level (low 1, medium 2, high 3), an orange `!` box for urgent, three
 * dashes for none. `currentColor`, 14×14.
 */
export function PriorityBars({ priority, className }: { priority: number; className?: string }) {
   const svg = (children: React.ReactNode) => (
      <svg viewBox="0 0 14 14" className={cn("shrink-0", className)} aria-hidden>
         {children}
      </svg>
   );
   if (priority === 1)
      return svg(
         <>
            <rect x="1" y="1" width="12" height="12" rx="3" className="fill-orange-500" />
            <path d="M7 3.8v4" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="7" cy="10.2" r="0.95" fill="#fff" />
         </>,
      );
   if (priority < 2 || priority > 4)
      return svg(
         [2, 6, 10].map((x) => (
            <rect key={x} x={x} y="6.25" width="2.5" height="1.5" rx="0.5" fill="currentColor" />
         )),
      );
   const lit = 5 - priority;
   return svg(
      [0, 1, 2].map((i) => (
         <rect
            key={i}
            x={1.5 + i * 4}
            y={8 - i * 3}
            width="3"
            height={4 + i * 3}
            rx="0.75"
            fill="currentColor"
            opacity={i < lit ? 1 : 0.3}
         />
      )),
   );
}
