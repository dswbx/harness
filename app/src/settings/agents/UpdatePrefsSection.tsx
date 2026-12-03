import type { AgentInfo, UpdatePrefs } from "@harness/api";
import {
   Button,
   Select,
   SelectContent,
   SelectItem,
   SelectTrigger,
   SelectValue,
   Spinner,
} from "@harness/ui";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { AUTO_INSTALL, CHECK_EVERY, checkedLine, NOTIFY } from "./updates";
import type { AgentUpdatesApi } from "./useAgentUpdates";

/** One setting: label and note on the left, its control on the right. */
function Row({ label, note, children }: { label: string; note: ReactNode; children: ReactNode }) {
   return (
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-3 py-2.5">
         <div className="min-w-0">
            <div className="font-medium">{label}</div>
            <div className="text-xs text-muted-foreground">{note}</div>
         </div>
         <div className="flex items-center gap-2">{children}</div>
      </div>
   );
}

function Choice<K extends keyof UpdatePrefs>({
   api,
   field,
   label,
   options,
}: {
   api: AgentUpdatesApi;
   field: K;
   label: string;
   options: { value: NonNullable<UpdatePrefs[K]>; label: string }[];
}) {
   return (
      <Select
         value={api.prefs[field]}
         onValueChange={(v) => void api.setPrefs({ [field]: v } as UpdatePrefs)}
      >
         <SelectTrigger aria-label={label} className="w-48">
            <SelectValue />
         </SelectTrigger>
         <SelectContent>
            {options.map((o) => (
               <SelectItem key={o.value} value={o.value}>
                  {o.label}
               </SelectItem>
            ))}
         </SelectContent>
      </Select>
   );
}

/** The bottom of the Agents overview: when to check for updates, how to tell, what installs on its own, skipped versions. */
export function UpdatePrefsSection({ api, agents }: { api: AgentUpdatesApi; agents: AgentInfo[] }) {
   const u = api.updates;
   const skipped = Object.entries(u?.skipped ?? {}).flatMap(([id, versions]) =>
      versions.map((v) => ({ id, v, name: agents.find((a) => a.id === id)?.name ?? id })),
   );
   return (
      <section className="mt-8 grid gap-2 text-sm">
         <h3 className="font-medium">Update checks</h3>
         <div className="divide-y rounded-lg border">
            <Row
               label="Check for Agent updates"
               note={
                  <>
                     {checkedLine(u)}
                     {u?.error && (
                        <span role="alert" className="block text-destructive">
                           {u.error}
                        </span>
                     )}
                  </>
               }
            >
               <Button
                  size="sm"
                  variant="outline"
                  disabled={!u || u.checking}
                  onClick={() => void api.checkNow()}
               >
                  {u?.checking ? <Spinner /> : <RefreshCw />} Check now
               </Button>
               <Choice
                  api={api}
                  field="check_every"
                  label="Check frequency"
                  options={CHECK_EVERY}
               />
            </Row>
            <Row label="Notify with" note="How found updates are announced.">
               <Choice api={api} field="notify" label="Notify with" options={NOTIFY} />
            </Row>
            <Row label="Install on their own" note="Held Agents never update.">
               <Choice
                  api={api}
                  field="auto_install"
                  label="Install on their own"
                  options={AUTO_INSTALL}
               />
            </Row>
            <Row
               label="Skipped versions"
               note={skipped.length ? "Not offered and never installed on their own." : "None."}
            >
               {skipped.length > 0 && (
                  <ul className="grid gap-1.5">
                     {skipped.map((s) => (
                        <li key={`${s.id}@${s.v}`} className="flex items-center justify-end gap-3">
                           <span>
                              {s.name} <span className="font-mono text-xs">v{s.v}</span>
                           </span>
                           <Button
                              size="sm"
                              variant="outline"
                              onClick={() => void api.skip(s.id, s.v, false)}
                           >
                              Unskip
                           </Button>
                        </li>
                     ))}
                  </ul>
               )}
            </Row>
         </div>
      </section>
   );
}
