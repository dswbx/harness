import type { HarnessClient, LinearStatus } from "@harness/api";
import { errText } from "@harness/api";
import { Badge, Button, Input, Switch } from "@harness/ui";
import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { SectionHeader } from "./SectionHeader";

/** A team key as Linear builds issue keys from it. Also the rule the core uses for bare keys. */
const PREFIX_RE = /^[A-Z][A-Z0-9_]{0,9}$/;

/** Settings > Integrations: outside services the Harness reads with the user's own key (ADR 0044). */
export function IntegrationsPanel({ client }: { client: HarnessClient }) {
   return (
      <div>
         <SectionHeader
            title="Integrations"
            description="Outside services the Harness reads with your own account."
         />
         <GithubRow client={client} />
         <LinearCard client={client} />
      </div>
   );
}

function GithubRow({ client }: { client: HarnessClient }) {
   const [login, setLogin] = useState<string | null | undefined>(undefined);
   useEffect(() => {
      let live = true;
      client.githubStatus().then(
         (l) => live && setLogin(l),
         () => live && setLogin(null),
      );
      return () => {
         live = false;
      };
   }, [client]);
   return (
      <section className="max-w-lg">
         <h3 className="text-sm font-medium">GitHub</h3>
         <p className="mt-1 text-sm text-muted-foreground">
            {login === undefined ? (
               "Checking..."
            ) : login ? (
               <>
                  Connected as <span className="select-text font-medium">{login}</span>.
               </>
            ) : (
               <>
                  Not signed in: run <code className="select-text font-mono">gh auth login</code> or
                  set <code className="select-text font-mono">GH_TOKEN</code>.
               </>
            )}
         </p>
      </section>
   );
}

function LinearCard({ client }: { client: HarnessClient }) {
   const [status, setStatus] = useState<LinearStatus | null>(null);
   const [loadError, setLoadError] = useState<string | null>(null);
   const load = useCallback(
      () =>
         client.linearStatus().then(
            (s) => {
               setStatus(s);
               setLoadError(null);
            },
            (e) => setLoadError(errText(e)),
         ),
      [client],
   );
   useEffect(() => {
      void load();
      let off: (() => void) | undefined;
      let gone = false;
      client
         .onLinearChanged(() => void load())
         .then((u) => {
            if (gone) u();
            else off = u;
         });
      return () => {
         gone = true;
         off?.();
      };
   }, [client, load]);
   return (
      <section className="mt-8 max-w-lg">
         <h3 className="text-sm font-medium">Linear</h3>
         {loadError && (
            <p role="alert" className="mt-1 select-text text-xs text-destructive">
               {loadError}
            </p>
         )}
         {status && (
            <>
               <Connection client={client} status={status} onStatus={setStatus} />
               <Settings client={client} status={status} />
            </>
         )}
      </section>
   );
}

/** Linear could not be reached (the key is kept, not rejected). */
const unreachable = (error: string) => `Can't reach Linear: ${error.replace(/^Linear: /, "")}`;

function Connection({
   client,
   status,
   onStatus,
}: {
   client: HarnessClient;
   status: LinearStatus;
   onStatus: (s: LinearStatus) => void;
}) {
   const [replacing, setReplacing] = useState(false);
   const [key, setKey] = useState("");
   const [pending, setPending] = useState(false);
   const [error, setError] = useState<string | null>(null);
   const [tested, setTested] = useState<string | null>(null);
   const run = async (fn: () => Promise<LinearStatus>, done?: (s: LinearStatus) => void) => {
      setPending(true);
      setError(null);
      setTested(null);
      try {
         const s = await fn();
         onStatus(s);
         done?.(s);
      } catch (e) {
         setError(errText(e));
      } finally {
         setPending(false);
      }
   };
   const connect = () =>
      run(
         () => client.linearSetKey(key.trim()),
         () => {
            setKey("");
            setReplacing(false);
         },
      );
   const showInput = !status.connected || replacing;
   const fromEnv = status.source === "env";
   const keyNote = (
      <p className="text-xs text-muted-foreground">
         {fromEnv ? (
            <>
               The key comes from <code className="font-mono">LINEAR_API_KEY</code>. To change it,
               set that variable and restart the app.
            </>
         ) : (
            "The key is stored in the Keychain."
         )}
      </p>
   );
   return (
      <div className="mt-1 grid gap-3 text-sm">
         {status.connected && status.error && !replacing && (
            <div className="grid gap-1">
               <p role="alert" className="select-text text-xs text-destructive">
                  {unreachable(status.error)}
               </p>
               {keyNote}
            </div>
         )}
         {status.connected && !status.error && status.workspace && !replacing && (
            <div className="grid gap-1">
               <p className="text-muted-foreground">
                  Workspace <span className="select-text font-medium">{status.workspace.name}</span>
                  {status.user && (
                     <>
                        , signed in as{" "}
                        <span className="select-text font-medium">{status.user}</span>
                     </>
                  )}
                  .
               </p>
               {status.teams.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                     <span className="text-muted-foreground">Teams</span>
                     {status.teams.map((t) => (
                        <Badge key={t.key} variant="secondary" title={t.name}>
                           {t.key}
                        </Badge>
                     ))}
                  </div>
               )}
               {keyNote}
            </div>
         )}
         {showInput && (
            <form
               className="grid gap-2"
               onSubmit={(e) => {
                  e.preventDefault();
                  if (key.trim()) void connect();
                  else setError("Enter a key.");
               }}
            >
               <label className="grid gap-1.5">
                  <span className="text-muted-foreground">Personal API key</span>
                  <Input
                     type="password"
                     autoComplete="off"
                     className="font-mono text-xs"
                     value={key}
                     placeholder="lin_api_..."
                     disabled={pending}
                     onChange={(e) => setKey(e.target.value)}
                  />
               </label>
               <div className="flex gap-2">
                  <Button type="submit" size="sm" disabled={pending || !key.trim()}>
                     {pending ? "Connecting..." : "Connect"}
                  </Button>
                  {replacing && (
                     <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => {
                           setReplacing(false);
                           setKey("");
                           setError(null);
                        }}
                     >
                        Cancel
                     </Button>
                  )}
               </div>
               <p className="text-xs text-muted-foreground">
                  Create a key in Linear › Settings › Security & access › Personal API keys.
               </p>
            </form>
         )}
         {status.connected && !replacing && (
            <div className="flex flex-wrap gap-2">
               <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                     run(
                        () => client.linearStatus(true),
                        (s) =>
                           setTested(
                              !s.connected
                                 ? (s.error ?? "Linear did not accept the key.")
                                 : s.error
                                   ? "Still can't reach Linear."
                                   : "Works.",
                           ),
                     )
                  }
               >
                  Test
               </Button>
               {!fromEnv && (
                  <>
                     <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => setReplacing(true)}
                     >
                        Replace key
                     </Button>
                     <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => void run(() => client.linearClearKey())}
                     >
                        Disconnect
                     </Button>
                  </>
               )}
            </div>
         )}
         {tested && <p className="select-text text-xs text-muted-foreground">{tested}</p>}
         {status.error && !status.connected && (
            <p role="alert" className="select-text text-xs text-destructive">
               {status.error}
            </p>
         )}
         {error && (
            <p role="alert" className="select-text text-xs text-destructive">
               {error}
            </p>
         )}
      </div>
   );
}

/** The saved settings with the change on top; the whole object goes to the core. */
function useLinearSettings(client: HarnessClient, status: LinearStatus) {
   const [settings, setSettings] = useState(status.settings);
   const [error, setError] = useState<string | null>(null);
   useEffect(() => setSettings(status.settings), [status.settings]);
   const save = (patch: Partial<typeof settings>) => {
      const before = settings;
      const next = { ...settings, ...patch };
      setSettings(next);
      setError(null);
      client.setLinearSettings(next).catch((e) => {
         setSettings(before);
         setError(errText(e));
      });
   };
   return { settings, save, error };
}

/** One saved copy of the settings for both parts, so one write never undoes the other. */
function Settings({ client, status }: { client: HarnessClient; status: LinearStatus }) {
   const linear = useLinearSettings(client, status);
   return (
      <>
         <Prefixes linear={linear} teams={status.teams.map((t) => t.key)} />
         <Toggles linear={linear} />
         {linear.error && (
            <p role="alert" className="mt-3 select-text text-xs text-destructive">
               {linear.error}
            </p>
         )}
      </>
   );
}

type LinearSettingsState = ReturnType<typeof useLinearSettings>;

function Prefixes({ linear, teams }: { linear: LinearSettingsState; teams: string[] }) {
   const { settings, save } = linear;
   const [text, setText] = useState("");
   const [bad, setBad] = useState<string | null>(null);
   const prefixes = settings.prefixes ?? [];
   const add = (raw: string) => {
      const p = raw.trim().toUpperCase();
      if (!p) return;
      if (!PREFIX_RE.test(p)) {
         setBad(`"${p}" is not a valid key: use A-Z, 0-9 and _, up to 10 characters.`);
         return;
      }
      setBad(null);
      setText("");
      if (!prefixes.includes(p)) save({ prefixes: [...prefixes, p] });
   };
   const suggestions = teams.filter((k) => !prefixes.includes(k));
   return (
      <div className="mt-6 grid gap-2 text-sm">
         <span className="font-medium">Issue key prefixes to chip</span>
         <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-input px-2 py-1.5">
            {prefixes.map((p) => (
               <Badge key={p} variant="secondary" className="gap-1 pr-1">
                  {p}
                  <button
                     type="button"
                     aria-label={`Remove ${p}`}
                     className="rounded-sm hover:bg-accent"
                     onClick={() => save({ prefixes: prefixes.filter((x) => x !== p) })}
                  >
                     <X className="size-3" />
                  </button>
               </Badge>
            ))}
            <input
               aria-label="Add issue key prefix"
               className="min-w-20 flex-1 bg-transparent text-xs outline-none"
               value={text}
               placeholder={prefixes.length ? "" : "HAR"}
               onChange={(e) => {
                  const v = e.target.value;
                  if (v.endsWith(",")) add(v.slice(0, -1));
                  else setText(v);
               }}
               onKeyDown={(e) => {
                  if (e.key === "Enter") {
                     e.preventDefault();
                     add(text);
                  } else if (e.key === "Backspace" && !text && prefixes.length) {
                     save({ prefixes: prefixes.slice(0, -1) });
                  }
               }}
               onBlur={() => text.trim() && add(text)}
            />
         </div>
         {suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
               {suggestions.map((k) => (
                  <Button
                     key={k}
                     size="sm"
                     variant="outline"
                     className="h-6 px-2 text-xs"
                     onClick={() => add(k)}
                  >
                     + {k}
                  </Button>
               ))}
            </div>
         )}
         <p className="text-xs text-muted-foreground">
            A bare key chips only after PREFIX- and a digit, e.g. HAR-12. Other text never triggers
            a lookup. Linear URLs always chip.
         </p>
         {bad && (
            <p role="alert" className="select-text text-xs text-destructive">
               {bad}
            </p>
         )}
      </div>
   );
}

function Toggles({ linear }: { linear: LinearSettingsState }) {
   const { settings, save } = linear;
   return (
      <div className="mt-6 grid gap-3 text-sm">
         <ToggleRow
            id="linear-issue-context"
            label="Add issue title and description to the turn when a prompt has an issue chip"
            checked={settings.issue_context ?? true}
            onChange={(v) => save({ issue_context: v })}
         />
         <ToggleRow
            id="linear-agent-tools"
            label="Agent tools linear_get and linear_search"
            checked={settings.agent_tools ?? true}
            onChange={(v) => save({ agent_tools: v })}
         />
      </div>
   );
}

function ToggleRow({
   id,
   label,
   checked,
   onChange,
}: {
   id: string;
   label: string;
   checked: boolean;
   onChange: (v: boolean) => void;
}) {
   return (
      <div className="flex items-start gap-4">
         <label htmlFor={id} className="flex-1 text-muted-foreground">
            {label}
         </label>
         <Switch id={id} aria-label={label} checked={checked} onCheckedChange={onChange} />
      </div>
   );
}
