import {
   type AgentInfo,
   type HarnessClient,
   openExternalLink,
   type RegistryAgent,
} from "@harness/api";
import { Badge } from "@harness/ui";
import { useEffect, useState } from "react";

/** What an installed Agent is: description, website, how it runs, its checksum, the Sessions using it. */
export function OverviewTab({
   client,
   agent: a,
   registry: reg,
}: {
   client: HarnessClient;
   agent: AgentInfo;
   /** Its ACP Registry entry, if it has one. */
   registry: RegistryAgent | undefined;
}) {
   const [sessions, setSessions] = useState<number | null>(null);
   useEffect(() => {
      let live = true;
      client.listSessions().then(
         (list) =>
            live && setSessions(list.filter((s) => !s.archived && s.agent_id === a.id).length),
         () => live && setSessions(null),
      );
      return () => {
         live = false;
      };
   }, [client, a.id]);

   const custom = a.source?.type !== "registry";
   const sha = a.install?.sha256;
   return (
      <div className="grid gap-4">
         {reg?.description && <p>{reg.description}</p>}
         <dl className="grid grid-cols-[10rem_minmax(0,1fr)] gap-x-4 gap-y-2.5">
            {reg?.website && (
               <Row label="Website">
                  <a
                     href={reg.website}
                     target="_blank"
                     rel="noreferrer"
                     onClick={(e) => openExternalLink(e, reg.website!)}
                     className="text-primary underline-offset-4 hover:underline"
                  >
                     {reg.website}
                  </a>
               </Row>
            )}
            <Row label="Install method">
               {custom ? "Custom Agent" : (reg?.install_method ?? "Not in the registry")}
            </Row>
            {custom && (
               <Row label="Command">
                  <code className="font-mono text-xs break-all">
                     {[a.command, ...a.args].join(" ")}
                  </code>
               </Row>
            )}
            {(sha || a.install?.unverified) && (
               <Row label="Download">
                  {a.install?.unverified ? (
                     <Badge variant="warning">unverified download</Badge>
                  ) : (
                     <code className="font-mono text-xs break-all">sha256 {sha}</code>
                  )}
               </Row>
            )}
            <Row label="Sessions using it">
               {sessions === null ? "–" : sessions === 0 ? "None" : sessions}
            </Row>
         </dl>
      </div>
   );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
   return (
      <>
         <dt className="text-muted-foreground">{label}</dt>
         <dd className="min-w-0">{children}</dd>
      </>
   );
}
