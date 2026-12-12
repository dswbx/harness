import {
   type AccountInfo,
   type AgentInfo,
   type AgentOptionDef,
   type AgentProcessInfo,
   type AgentSettingsInfo,
   type EnvVar,
   errText,
   type HarnessClient,
} from "@harness/api";
import {
   Button,
   Input,
   Select,
   SelectContent,
   SelectItem,
   SelectTrigger,
   SelectValue,
   Spinner,
   Switch,
} from "@harness/ui";
import { RotateCw } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { EnvTable } from "./EnvTable";

/**
 * An Agent's settings: catalog options by group (switches, numbers and selects, each one env var
 * or one key of a JSON env var), its env
 * rows, and a note with "Restart them" while running Sessions keep older values.
 */
export function SettingsTab({
   client,
   agent: a,
   version = 0,
   accounts,
   envAccount,
}: {
   client: HarnessClient;
   agent: AgentInfo;
   /** Bumps on AgentsChanged: reloads. */
   version?: number;
   /** The Agent's accounts: env rows can apply to one of them. Options apply to all. */
   accounts?: AccountInfo[];
   /** The account whose env rows to show first; null: every row. */
   envAccount?: string | null;
}) {
   const [settings, setSettings] = useState<AgentSettingsInfo | null>(null);
   const [error, setError] = useState<string | null>(null);

   // biome-ignore lint/correctness/useExhaustiveDependencies: `version` asks for a reload.
   useEffect(() => {
      let live = true;
      client.getAgentSettings(a.id).then(
         (s) => live && setSettings(s),
         (e) => live && setError(errText(e)),
      );
      return () => {
         live = false;
      };
   }, [client, a.id, version]);

   const save = useCallback(async (call: () => Promise<AgentSettingsInfo>) => {
      try {
         setSettings(await call());
         setError(null);
         return true;
      } catch (e) {
         setError(errText(e));
         return false;
      }
   }, []);
   const setOption = (id: string, value: string | null) =>
      void save(() => client.setAgentOptions(a.id, { [id]: value }));
   const saveEnv = (env: EnvVar[], secrets: Record<string, string> = {}) =>
      save(() => client.setAgentEnv(a.id, env, secrets));

   if (!settings)
      return error ? (
         <p role="alert" className="text-destructive">
            {error}
         </p>
      ) : (
         <Spinner />
      );
   return (
      <div className="grid gap-6">
         {error && (
            <p role="alert" className="text-destructive">
               {error}
            </p>
         )}
         <RestartNote
            processes={settings.processes}
            onRestart={async (ids) => {
               try {
                  const r = await client.restartAgentProcesses(ids);
                  await save(() => client.getAgentSettings(a.id));
                  return r;
               } catch (e) {
                  setError(errText(e));
                  return { restarted: [], skipped: [] };
               }
            }}
         />
         {settings.catalog.length > 0 && <Options settings={settings} onChange={setOption} />}
         <EnvTable settings={settings} onSave={saveEnv} accounts={accounts} view={envAccount} />
      </div>
   );
}

/** Groups in the catalog's order. */
function groups(catalog: AgentOptionDef[]): [string, AgentOptionDef[]][] {
   const out = new Map<string, AgentOptionDef[]>();
   for (const d of catalog) out.set(d.group, [...(out.get(d.group) ?? []), d]);
   return [...out];
}

function Options({
   settings: s,
   onChange,
}: {
   settings: AgentSettingsInfo;
   onChange: (id: string, value: string | null) => void;
}) {
   return (
      <div className="grid gap-4">
         {groups(s.catalog).map(([group, defs]) => (
            <section key={group} className="grid gap-2" aria-label={group}>
               <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {group}
               </h3>
               <div className="divide-y rounded-lg border">
                  {defs.map((d) => (
                     <OptionRow
                        key={d.id}
                        def={d}
                        value={s.options[d.id] ?? null}
                        onChange={(v) => onChange(d.id, v)}
                     />
                  ))}
               </div>
            </section>
         ))}
      </div>
   );
}

function OptionRow({
   def: d,
   value,
   onChange,
}: {
   def: AgentOptionDef;
   value: string | null;
   onChange: (value: string | null) => void;
}) {
   const id = useId();
   const k = d.kind;
   return (
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-3 py-2.5">
         <label htmlFor={id} className="min-w-0">
            <div className="font-medium">{d.label}</div>
            {d.description && <p className="text-xs text-muted-foreground">{d.description}</p>}
            <code className="text-xs text-muted-foreground">
               {d.env}
               {d.key && ` › ${d.key}`}
               {k.type === "switch" && `${d.key ? " = " : "="}${k.on}`}
            </code>
         </label>
         <div className="flex items-center gap-2">
            {/* "Default" (switches; fields say it themselves) and Reset share one slot: no shift. */}
            <span className="grid justify-items-end">
               <span
                  className={`text-xs text-muted-foreground [grid-area:1/1] self-center ${value === null && k.type === "switch" ? "" : "invisible"}`}
               >
                  Default
               </span>
               <Button
                  size="sm"
                  variant="ghost"
                  className={`h-7 px-2 text-xs [grid-area:1/1] ${value === null ? "invisible" : ""}`}
                  aria-label={`Reset ${d.label}`}
                  aria-hidden={value === null || undefined}
                  tabIndex={value === null ? -1 : undefined}
                  onClick={() => onChange(null)}
               >
                  Reset
               </Button>
            </span>
            {k.type === "switch" ? (
               <Switch
                  id={id}
                  checked={value === k.on}
                  onCheckedChange={(on) => onChange(on ? k.on : null)}
               />
            ) : k.type === "select" ? (
               <Select value={value ?? ""} onValueChange={(v) => onChange(v || null)}>
                  <SelectTrigger id={id} className="h-8 w-[10.5rem]">
                     <SelectValue placeholder="Default" />
                  </SelectTrigger>
                  <SelectContent>
                     {k.options.map((c) => (
                        <SelectItem key={c.value} value={c.value}>
                           {c.label}
                        </SelectItem>
                     ))}
                  </SelectContent>
               </Select>
            ) : (
               <>
                  <Input
                     id={id}
                     key={value ?? ""}
                     inputMode="numeric"
                     className="h-8 w-28 text-right"
                     placeholder="Default"
                     title={range(k.min, k.max)}
                     defaultValue={value ?? ""}
                     onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== (value ?? "")) onChange(v || null);
                     }}
                     onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                  {k.unit && <span className="w-12 text-xs text-muted-foreground">{k.unit}</span>}
               </>
            )}
         </div>
      </div>
   );
}

/** "1 – 100" for a number's bounds; undefined without any. */
function range(min?: number | null, max?: number | null): string | undefined {
   if (min == null && max == null) return undefined;
   if (max == null) return `At least ${min}`;
   if (min == null) return `At most ${max}`;
   return `${min} – ${max}`;
}

/** "N running sessions keep the old values" with "Restart them"; working ones are skipped and named. */
export function RestartNote({
   processes,
   onRestart,
}: {
   processes: AgentProcessInfo[];
   onRestart: (ids: string[]) => Promise<{ restarted: string[]; skipped: string[] }>;
}) {
   const [busy, setBusy] = useState(false);
   const [skipped, setSkipped] = useState<string[]>([]);
   const stale = processes.filter((p) => p.stale);
   if (!stale.length && !skipped.length) return null;
   const titles = (ids: string[]) =>
      ids.map((id) => processes.find((p) => p.session_id === id)?.title ?? id).join(", ");
   return (
      <div
         role="status"
         className="flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5"
      >
         <div className="min-w-0 flex-1">
            {stale.length > 0 && (
               <p>
                  New sessions use these values. {stale.length} running{" "}
                  {stale.length === 1 ? "session keeps" : "sessions keep"} the old values.
               </p>
            )}
            {skipped.length > 0 && (
               <p className="text-xs text-muted-foreground">
                  Still working, not restarted: {titles(skipped)}
               </p>
            )}
         </div>
         {stale.length > 0 && (
            <Button
               size="sm"
               variant="outline"
               disabled={busy}
               onClick={async () => {
                  setBusy(true);
                  try {
                     setSkipped((await onRestart(stale.map((p) => p.session_id))).skipped);
                  } finally {
                     setBusy(false);
                  }
               }}
            >
               {busy ? <Spinner /> : <RotateCw />} Restart them
            </Button>
         )}
      </div>
   );
}
