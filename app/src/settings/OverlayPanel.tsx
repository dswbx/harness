import type {
   AgentAccountsInfo,
   AgentInfo,
   HarnessClient,
   OverlayPosition,
   QuickAgent,
} from "@harness/api";
import { errText, inTauri } from "@harness/api";
import {
   Button,
   cn,
   Input,
   Select,
   SelectContent,
   SelectItem,
   SelectTrigger,
   SelectValue,
} from "@harness/ui";
import { useEffect, useState } from "react";
import { getOverlaySettings, type OverlayConfig, setOverlaySettings } from "../overlay/overlayHost";
import { SectionHeader } from "./SectionHeader";

const POSITIONS: { id: OverlayPosition; label: string; hint: string }[] = [
   { id: "cursor", label: "At the mouse", hint: "Opens where the pointer is" },
   { id: "bottom", label: "Bottom center", hint: "Opens above the Dock of that screen" },
];

/** A choice of the quick Agent menu: `agentId` or `agentId\u0000accountId`. */
const SEP = "\u0000";

/** "Last used", then each Agent · Account (just the Agent when it has only its implicit account). */
function quickChoices(
   agents: AgentInfo[],
   accounts: AgentAccountsInfo[],
): { value: string; label: string }[] {
   return agents.flatMap((a) => {
      const own = accounts.find((x) => x.agent_id === a.id)?.accounts ?? [];
      if (own.length <= 1 && (own[0]?.implicit ?? true)) return [{ value: a.id, label: a.name }];
      return own.map((acc) => ({
         value: `${a.id}${SEP}${acc.id}`,
         label: `${a.name} · ${acc.name}`,
      }));
   });
}

/** The Select value of a stored quick Agent; "last" for none. */
const choiceOf = (q: QuickAgent | null): string =>
   !q || q.mode === "last"
      ? "last"
      : q.account_id
        ? `${q.agent_id}${SEP}${q.account_id}`
        : q.agent_id;

const quickOf = (value: string): QuickAgent => {
   if (value === "last") return { mode: "last" };
   const [agent_id = "", account_id] = value.split(SEP);
   return { mode: "fixed", agent_id, account_id: account_id ?? null };
};

/**
 * "Agent for quick sessions": the Agent (and account) new Quick Sessions start with, else the last used
 * one. In the browser too: the main window's Quick group uses it.
 */
function QuickAgentField({ client }: { client: HarnessClient }) {
   const [choices, setChoices] = useState<{ value: string; label: string }[] | null>(null);
   const [value, setValue] = useState("last");
   const [error, setError] = useState<string | null>(null);
   useEffect(() => {
      let live = true;
      Promise.all([
         client.listAgents(),
         // Without them the choices are the Agents alone.
         client.listAgentAccounts().catch((): AgentAccountsInfo[] => []),
         client.getAppSetting("quick_agent"),
      ]).then(
         ([agents, accounts, stored]) => {
            if (!live) return;
            setChoices(quickChoices(agents, accounts));
            setValue(choiceOf((stored as QuickAgent | null) ?? null));
         },
         (e) => live && setError(errText(e)),
      );
      return () => {
         live = false;
      };
   }, [client]);
   const pick = (v: string) => {
      const before = value;
      setValue(v);
      setError(null);
      client.setAppSetting("quick_agent", quickOf(v)).catch((e) => {
         setValue(before);
         setError(errText(e));
      });
   };
   // A stored Agent or account that is gone: shown as it is, so the Select is not blank.
   const listed = !choices || value === "last" || choices.some((c) => c.value === value);
   return (
      <div className="mt-5 grid max-w-lg grid-cols-1 gap-1.5 text-sm">
         <span className="text-muted-foreground">Agent for quick sessions</span>
         <Select value={value} onValueChange={pick} disabled={!choices}>
            <SelectTrigger aria-label="Agent for quick sessions" className="w-full">
               <SelectValue />
            </SelectTrigger>
            <SelectContent>
               <SelectItem value="last">Last used</SelectItem>
               {choices?.map((c) => (
                  <SelectItem key={c.value} value={c.value}>
                     {c.label}
                  </SelectItem>
               ))}
               {!listed && (
                  <SelectItem value={value}>
                     {value.split(SEP).join(" · ")} (not installed)
                  </SelectItem>
               )}
            </SelectContent>
         </Select>
         <span className="text-xs text-muted-foreground">
            New Quick Sessions start with it. "Last used" takes the Agent you sent with last.
         </span>
         {error && (
            <p role="alert" className="text-xs text-destructive">
               {error}
            </p>
         )}
      </div>
   );
}

/** Settings > Quick overlay: the global shortcut, where the prompt opens (ADR 0022), and the quick Agent. */
export function OverlayPanel({ client }: { client: HarnessClient }) {
   const [settings, setSettings] = useState<OverlayConfig | null>(null);
   const [shortcut, setShortcut] = useState("");
   const [error, setError] = useState<string | null>(null);
   useEffect(() => {
      if (!inTauri()) return;
      getOverlaySettings().then(
         (st) => {
            setSettings(st.settings);
            setShortcut(st.settings.shortcut);
            setError(st.shortcut_error);
         },
         (e) => setError(errText(e)),
      );
   }, []);
   const save = (next: OverlayConfig) =>
      setOverlaySettings(next).then(
         (st) => {
            setSettings(st.settings);
            setShortcut(st.settings.shortcut);
            setError(null);
         },
         (e) => setError(errText(e)),
      );
   if (!inTauri())
      return (
         <div>
            <SectionHeader
               title="Quick overlay"
               description="Only in the desktop app: a global shortcut opens a floating prompt that starts a Quick Session."
            />
            <QuickAgentField client={client} />
         </div>
      );
   if (!settings)
      return error ? (
         <div>
            <p className="text-sm text-destructive">{error}</p>
            <QuickAgentField client={client} />
         </div>
      ) : null;
   const changed = shortcut.trim() !== settings.shortcut;
   return (
      <div>
         <SectionHeader
            title="Quick overlay"
            description="A global shortcut opens a floating prompt over any app. Sending starts a Quick Session that stays on top as a small chat."
         />
         <form
            className="grid max-w-lg grid-cols-1 gap-1.5 text-sm"
            onSubmit={(e) => {
               e.preventDefault();
               if (shortcut.trim()) void save({ ...settings, shortcut: shortcut.trim() });
            }}
         >
            <span className="text-muted-foreground">Shortcut</span>
            <div className="flex gap-2">
               <Input
                  className="font-mono text-xs"
                  value={shortcut}
                  onChange={(e) => setShortcut(e.target.value)}
                  aria-label="Shortcut"
                  placeholder="Alt+Space"
               />
               <Button type="submit" variant="outline" disabled={!changed || !shortcut.trim()}>
                  Save
               </Button>
            </div>
            <span className="text-xs text-muted-foreground">
               For example Alt+Space or CmdOrCtrl+Shift+K. Another app (Raycast, Alfred) may already
               use it.
            </span>
            {error && (
               <p role="alert" className="text-xs text-destructive">
                  {error}
               </p>
            )}
         </form>
         <div
            role="radiogroup"
            aria-label="Opens"
            className="mt-5 grid max-w-lg grid-cols-1 gap-1.5"
         >
            <span className="text-sm text-muted-foreground">Opens</span>
            {POSITIONS.map((p) => {
               const on = settings.position === p.id;
               return (
                  <button
                     key={p.id}
                     role="radio"
                     aria-checked={on}
                     onClick={() => void save({ ...settings, position: p.id })}
                     className={cn(
                        "flex items-center gap-3 rounded-md border px-3 py-2 text-left text-sm",
                        on
                           ? "border-primary bg-primary/10"
                           : "hover:bg-accent hover:text-accent-foreground",
                     )}
                  >
                     <span
                        className={cn(
                           "grid size-4 shrink-0 place-items-center rounded-full border border-muted-foreground/50",
                           on && "border-primary",
                        )}
                     >
                        {on && <span className="size-2 rounded-full bg-primary" />}
                     </span>
                     <span className="flex-1 font-medium">{p.label}</span>
                     <span className="text-xs text-muted-foreground">{p.hint}</span>
                  </button>
               );
            })}
         </div>
         <div className="mt-5 grid max-w-lg grid-cols-1 gap-1.5 text-sm">
            <label className="flex items-center gap-3">
               <button
                  type="button"
                  role="switch"
                  aria-checked={settings.window_context}
                  onClick={() =>
                     void save({ ...settings, window_context: !settings.window_context })
                  }
                  className={cn(
                     "relative h-4 w-7 shrink-0 rounded-full transition-colors",
                     settings.window_context ? "bg-primary" : "bg-muted-foreground/30",
                  )}
               >
                  <span
                     className={cn(
                        "absolute top-0.5 size-3 rounded-full bg-background transition-all",
                        settings.window_context ? "left-3.5" : "left-0.5",
                     )}
                  />
               </button>
               <span className="font-medium">Include window context</span>
            </label>
            <span className="text-xs text-muted-foreground">
               While the overlay is open, a chip shows the app you are looking at (with
               Accessibility on: its window title and selected text; for browsers, Finder and
               iTerm2: the page or folder). Each message sends it as an attachment unless you remove
               the chip.
            </span>
         </div>
         <QuickAgentField client={client} />
      </div>
   );
}
