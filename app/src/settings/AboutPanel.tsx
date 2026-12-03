import { type HarnessClient, openExternalLink } from "@harness/api";
import { Button } from "@harness/ui";
import { ArrowUpRight } from "lucide-react";
import { BusyTip } from "../updates/UpdateFooter";
import { releaseUrl, useAppVersion, useUpdate, useUpdateCheck } from "../updates/updates";
import { SearchIndexSection } from "./SearchIndexSection";
import { SectionHeader } from "./SectionHeader";
import { SemanticSearchSection } from "./SemanticSearchSection";

/** Version, the same opt-in update flow as the sidebar footer, the Search Index and semantic search. */
export function AboutPanel({ busy, client }: { busy: boolean; client: HarnessClient }) {
   const version = useAppVersion();
   const { state, restarting, install, restart } = useUpdate();
   const { checking, result, check } = useUpdateCheck();

   return (
      <div className="grid gap-6">
         <SectionHeader
            title="About"
            description="Harness looks for updates on launch and every hour. Nothing downloads until you choose Update."
         />
         <div className="grid gap-3 text-sm">
            <p>
               Version <span className="font-mono">{version ?? "…"}</span>
            </p>
            <div className="flex flex-wrap items-center gap-3">
               {state.kind === "idle" && (
                  <>
                     <Button
                        size="sm"
                        variant="outline"
                        disabled={checking}
                        onClick={() => void check()}
                     >
                        {checking ? "Checking…" : "Check for updates"}
                     </Button>
                     {result?.kind === "latest" && (
                        <span className="text-muted-foreground">You're up to date.</span>
                     )}
                     {result?.kind === "error" && (
                        <span role="alert" className="text-destructive">
                           {result.message}
                        </span>
                     )}
                  </>
               )}
               {(state.kind === "available" || state.kind === "failed") && (
                  <>
                     <Button size="sm" onClick={install}>
                        {state.kind === "failed" ? "Retry update to" : "Update to"} {state.version}
                     </Button>
                     <a
                        href={releaseUrl(state.version)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                        onClick={(e) => openExternalLink(e, releaseUrl(state.version))}
                     >
                        Changes <ArrowUpRight className="size-3.5" />
                     </a>
                     {state.kind === "failed" && (
                        <span role="alert" className="w-full text-destructive">
                           {state.error}
                        </span>
                     )}
                  </>
               )}
               {state.kind === "downloading" && (
                  <div className="grid w-full max-w-sm gap-2">
                     <div className="flex justify-between text-muted-foreground">
                        <span>Downloading {state.version}</span>
                        {state.percent != null && (
                           <span className="tabular-nums">{state.percent}%</span>
                        )}
                     </div>
                     <div className="h-1 overflow-hidden rounded-full bg-muted">
                        <div
                           className="h-full bg-blue-400 transition-[width]"
                           style={{ width: `${state.percent ?? 0}%` }}
                        />
                     </div>
                  </div>
               )}
               {state.kind === "ready" && (
                  <>
                     <BusyTip busy={busy}>
                        <Button size="sm" disabled={restarting || busy} onClick={restart}>
                           {restarting ? "Restarting…" : `Restart to finish (${state.version})`}
                        </Button>
                     </BusyTip>
                     <span className="text-muted-foreground">Installed, applies on restart.</span>
                  </>
               )}
            </div>
         </div>
         <SearchIndexSection client={client} />
         <SemanticSearchSection client={client} />
      </div>
   );
}
