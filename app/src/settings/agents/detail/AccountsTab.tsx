import {
   type AccountHome,
   type AccountIdentity,
   type AccountInfo,
   type AccountRule,
   type AgentAccountsInfo,
   type AgentInfo,
   errText,
   type HarnessClient,
   inTauri,
   pickFolderDialog,
   revealPath,
} from "@harness/api";
import {
   Badge,
   Button,
   Dialog,
   DialogContent,
   DialogDescription,
   DialogFooter,
   DialogHeader,
   DialogTitle,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuSeparator,
   DropdownMenuTrigger,
   Input,
   RenameDialog,
   Select,
   SelectContent,
   SelectItem,
   SelectTrigger,
   SelectValue,
   Spinner,
   ToggleGroup,
   ToggleGroupItem,
} from "@harness/ui";
import {
   ArrowDown,
   ArrowUp,
   Ellipsis,
   FolderOpen,
   LogIn,
   Pencil,
   Plus,
   Star,
   Trash2,
   X,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";

const AUTH: Record<AccountInfo["auth"], string> = {
   ready: "Signed in",
   needs_sign_in: "Needs sign-in",
   unknown: "Not seen yet",
};

/** Who the account is signed in as: "you@example.com · Acme", else how ("API key"); null: not known. */
function identityLabel(id: AccountIdentity | null | undefined): string | null {
   const who = id?.email || id?.method;
   return who ? [who, id?.org].filter(Boolean).join(" · ") : null;
}

/** The sign-in line: "Signed in as you@example.com · Acme", or the status and the identity. */
function signInLine(acc: AccountInfo): string {
   const who = identityLabel(acc.identity);
   if (!who) return AUTH[acc.auth];
   if (acc.auth === "ready") return `Signed in ${acc.identity?.email ? "as" : "with"} ${who}`;
   return `${AUTH[acc.auth]} · ${who}`;
}

/**
 * An Agent's accounts: one card each (sign-in status, config folder, own values, Sessions, a menu),
 * "Add account", and the Folder Rules that pick an account by a Session's folder. "Sign in" starts a
 * Quick Session on that account and opens it: the chat shows the Agent's own sign-in card.
 */
export function AccountsTab({
   client,
   agent: a,
   info,
   onApply,
   onEditValues,
   onOpenSession,
}: {
   client: HarnessClient;
   agent: AgentInfo;
   /** The Agent's accounts and rules; undefined while loading. */
   info: AgentAccountsInfo | undefined;
   /** Takes the list a change Command returned. */
   onApply: (all: AgentAccountsInfo[]) => void;
   /** Opens the Settings tab with this account's env rows. */
   onEditValues: (accountId: string) => void;
   /** Opens a Session (closes Settings); without it there is no "Sign in". */
   onOpenSession?: (sessionId: string) => void;
}) {
   const [adding, setAdding] = useState(false);
   const [error, setError] = useState<string | null>(null);
   const [renaming, setRenaming] = useState<AccountInfo | null>(null);
   const [toRemove, setToRemove] = useState<AccountInfo | null>(null);
   const [removeError, setRemoveError] = useState<string | null>(null);
   const [signingIn, setSigningIn] = useState<string | null>(null);

   if (!info) return <Spinner />;
   const many = info.accounts.length > 1;

   /** Runs a change; true when it went through. */
   const run = async (call: () => Promise<AgentAccountsInfo[]>) => {
      try {
         onApply(await call());
         setError(null);
         return true;
      } catch (e) {
         setError(errText(e));
         return false;
      }
   };

   const signIn = async (acc: AccountInfo) => {
      if (!onOpenSession) return;
      setSigningIn(acc.id);
      setError(null);
      try {
         const frontends = await client.listFrontends();
         const frontendId = (frontends.find((f) => f.id === "chat") ?? frontends[0])?.id;
         if (!frontendId) throw new Error("No Frontend is installed to open the Session in.");
         const id = await client.createQuickSession({
            agentId: a.id,
            frontendId,
            accountId: acc.id,
            title: many ? `Sign in: ${a.name} · ${acc.name}` : `Sign in: ${a.name}`,
         });
         // Opening it starts the Agent (a warm-up): its sign-in card shows without a prompt.
         onOpenSession(id);
      } catch (e) {
         setError(errText(e));
      } finally {
         setSigningIn(null);
      }
   };

   const remove = async () => {
      if (!toRemove) return;
      try {
         onApply(await client.removeAgentAccount(a.id, toRemove.id));
         setToRemove(null);
      } catch (e) {
         setRemoveError(errText(e));
      }
   };

   return (
      <div className="grid gap-6">
         <div className="flex items-start gap-4">
            <p className="flex-1 text-muted-foreground">
               {info.home_env ? (
                  <>
                     Each account has its own sign-in and config folder. The Harness starts the
                     Agent with <code className="font-mono text-xs">{info.home_env}</code> set to
                     that folder. A Session uses one account.
                  </>
               ) : (
                  "Each account has its own env values. A Session uses one account."
               )}
            </p>
            <Button variant="outline" onClick={() => setAdding(true)} disabled={adding}>
               <Plus /> Add account
            </Button>
         </div>

         {error && (
            <p role="alert" className="text-destructive">
               {error}
            </p>
         )}

         <ul className="grid gap-3" aria-label="Accounts">
            {info.accounts.map((acc) => (
               <AccountCard
                  key={acc.id}
                  account={acc}
                  info={info}
                  busy={signingIn === acc.id}
                  onSignIn={onOpenSession && (() => void signIn(acc))}
                  onRename={() => setRenaming(acc)}
                  onSetDefault={() => void run(() => client.setDefaultAgentAccount(a.id, acc.id))}
                  onRemove={
                     many
                        ? () => {
                             setToRemove(acc);
                             setRemoveError(null);
                          }
                        : undefined
                  }
                  onEditValues={() => onEditValues(acc.id)}
               />
            ))}
         </ul>

         {adding && (
            <AddAccount
               info={info}
               onCancel={() => setAdding(false)}
               onAdd={async (name, home) => {
                  if (await run(() => client.saveAgentAccount(a.id, { name, home })))
                     setAdding(false);
               }}
            />
         )}

         <FolderRules
            client={client}
            agentId={a.id}
            info={info}
            onSave={(rules) => run(() => client.setAccountRules(a.id, rules))}
         />

         <RenameDialog
            open={renaming !== null}
            onOpenChange={(o) => !o && setRenaming(null)}
            title="Rename account"
            label="Account name"
            value={renaming?.name ?? ""}
            onSave={async (name) => {
               if (!renaming) return;
               onApply(
                  await client.saveAgentAccount(a.id, {
                     id: renaming.id,
                     name,
                     home: renaming.home,
                  }),
               );
            }}
         />
         <Dialog open={toRemove !== null} onOpenChange={(o) => !o && setToRemove(null)}>
            <DialogContent>
               <DialogHeader>
                  <DialogTitle>Remove account?</DialogTitle>
                  <DialogDescription>
                     "{toRemove?.name}" will be removed with its own values and Folder Rules. Its
                     config folder is kept.
                  </DialogDescription>
               </DialogHeader>
               {removeError && (
                  <p role="alert" className="text-sm text-destructive">
                     {removeError}
                  </p>
               )}
               <DialogFooter>
                  <Button variant="outline" onClick={() => setToRemove(null)}>
                     Cancel
                  </Button>
                  <Button variant="destructive" onClick={() => void remove()}>
                     Remove
                  </Button>
               </DialogFooter>
            </DialogContent>
         </Dialog>
      </div>
   );
}

function AccountCard({
   account: acc,
   info,
   busy,
   onSignIn,
   onRename,
   onSetDefault,
   onRemove,
   onEditValues,
}: {
   account: AccountInfo;
   info: AgentAccountsInfo;
   busy: boolean;
   onSignIn?: () => void;
   onRename: () => void;
   onSetDefault: () => void;
   /** Absent for the last account: an Agent keeps one. */
   onRemove?: () => void;
   onEditValues: () => void;
}) {
   const reveal = inTauri() && acc.home_path ? acc.home_path : null;
   return (
      <li aria-label={acc.name} className="grid gap-3 rounded-lg border px-4 py-3">
         <div className="flex items-center gap-3">
            <span
               aria-hidden
               className="grid size-9 shrink-0 place-items-center rounded-md bg-muted font-semibold text-muted-foreground"
            >
               {acc.name.slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
               <div className="flex items-center gap-2">
                  <span className="truncate font-medium">{acc.name}</span>
                  {acc.is_default && <Badge variant="secondary">Default</Badge>}
               </div>
               <p className="truncate text-xs text-muted-foreground">{signInLine(acc)}</p>
            </div>
            {onSignIn && acc.auth !== "ready" && (
               <Button size="sm" variant="outline" disabled={busy} onClick={onSignIn}>
                  {busy ? <Spinner /> : <LogIn />} Sign in
               </Button>
            )}
            <DropdownMenu>
               <DropdownMenuTrigger asChild>
                  <Button
                     size="icon"
                     variant="ghost"
                     className="size-8"
                     aria-label={`${acc.name} actions`}
                  >
                     <Ellipsis />
                  </Button>
               </DropdownMenuTrigger>
               <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={onRename}>
                     <Pencil /> Rename…
                  </DropdownMenuItem>
                  {!acc.is_default && (
                     <DropdownMenuItem onSelect={onSetDefault}>
                        <Star /> Set default
                     </DropdownMenuItem>
                  )}
                  {reveal && (
                     <DropdownMenuItem onSelect={() => void revealPath(reveal).catch(() => {})}>
                        <FolderOpen /> Reveal folder
                     </DropdownMenuItem>
                  )}
                  {onRemove && (
                     <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                           className="text-destructive focus:text-destructive"
                           onSelect={onRemove}
                        >
                           <Trash2 /> Remove…
                        </DropdownMenuItem>
                     </>
                  )}
               </DropdownMenuContent>
            </DropdownMenu>
         </div>
         <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {info.home_env && (
               <Row label="Config folder">
                  <FolderLine account={acc} />
               </Row>
            )}
            <Row label="Own values">
               {`${acc.env_rows} ${acc.env_rows === 1 ? "env var" : "env vars"}`} ·{" "}
               <button
                  type="button"
                  className="text-primary underline-offset-4 hover:underline"
                  onClick={onEditValues}
               >
                  Edit in Settings
               </button>
            </Row>
            <Row label="Sessions">{acc.sessions}</Row>
         </dl>
      </li>
   );
}

function FolderLine({ account: acc }: { account: AccountInfo }) {
   const path = acc.home_path && <span className="font-mono">{acc.home_path}</span>;
   if (acc.home.type === "inherit")
      return (
         <>
            {path} <span className="text-muted-foreground">Shared with the terminal CLI</span>
         </>
      );
   if (acc.home.type === "managed")
      return (
         <>
            {path} <span className="text-muted-foreground">Managed by Harness</span>
         </>
      );
   if (acc.home.type === "unknown")
      return (
         <span className="text-muted-foreground">
            Set up by a newer version of Harness; update Harness to use it
         </span>
      );
   return path;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
   return (
      <>
         <dt className="text-muted-foreground">{label}</dt>
         <dd className="min-w-0 break-all">{children}</dd>
      </>
   );
}

function AddAccount({
   info,
   onAdd,
   onCancel,
}: {
   info: AgentAccountsInfo;
   onAdd: (name: string, home: AccountHome) => Promise<void>;
   onCancel: () => void;
}) {
   const [name, setName] = useState("");
   const [kind, setKind] = useState<"managed" | "folder">("managed");
   const [path, setPath] = useState("");
   const [busy, setBusy] = useState(false);
   const nameId = useId();
   const pathId = useId();
   const ok = !!name.trim() && (kind === "managed" || !info.home_env || !!path.trim());
   const add = async () => {
      if (!ok) return;
      const home: AccountHome = !info.home_env
         ? { type: "inherit" }
         : kind === "managed"
           ? { type: "managed" }
           : { type: "folder", path: path.trim() };
      setBusy(true);
      try {
         await onAdd(name.trim(), home);
      } finally {
         setBusy(false);
      }
   };
   return (
      <form
         aria-label="New account"
         className="grid gap-3 rounded-lg border px-4 py-3"
         onSubmit={(e) => {
            e.preventDefault();
            void add();
         }}
      >
         <h3 className="font-medium">New account</h3>
         <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
            <label htmlFor={nameId} className="text-muted-foreground">
               Name
            </label>
            <Input
               id={nameId}
               autoFocus
               placeholder="Work"
               value={name}
               onChange={(e) => setName(e.target.value)}
            />
            {info.home_env ? (
               <>
                  <span className="text-muted-foreground">Config folder</span>
                  <div className="grid gap-2">
                     <ToggleGroup
                        type="single"
                        aria-label="Config folder"
                        value={kind}
                        onValueChange={(v) => v && setKind(v as "managed" | "folder")}
                     >
                        <ToggleGroupItem value="managed">New folder</ToggleGroupItem>
                        <ToggleGroupItem value="folder">Existing folder</ToggleGroupItem>
                     </ToggleGroup>
                     <p className="text-xs text-muted-foreground">
                        {kind === "managed" ? (
                           "Separate sign-in. The Harness makes the folder."
                        ) : (
                           <>
                              Reuse a sign-in, for example{" "}
                              <code className="font-mono">{info.default_home ?? "~/.config"}</code>.
                           </>
                        )}
                     </p>
                  </div>
                  {kind === "folder" && (
                     <>
                        <label htmlFor={pathId} className="text-muted-foreground">
                           Folder
                        </label>
                        <div className="flex gap-2">
                           <Input
                              id={pathId}
                              className="font-mono text-xs"
                              placeholder={info.default_home ?? "~/folder"}
                              value={path}
                              onChange={(e) => setPath(e.target.value)}
                           />
                           {inTauri() && (
                              <Button
                                 type="button"
                                 variant="outline"
                                 onClick={async () => {
                                    const picked = await pickFolderDialog();
                                    if (picked) setPath(picked);
                                 }}
                              >
                                 Choose…
                              </Button>
                           )}
                        </div>
                     </>
                  )}
               </>
            ) : (
               <p className="col-span-2 text-xs text-muted-foreground">
                  Set this account's variables in the Settings tab.
               </p>
            )}
         </div>
         <div className="flex gap-2">
            <Button type="submit" disabled={!ok || busy}>
               {busy && <Spinner />} Add account
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
               Cancel
            </Button>
         </div>
      </form>
   );
}

/**
 * Folder Rules: ordered glob → account, the first match wins, else the default. A rule saves once its
 * pattern is set (blur or Enter); a test field shows which account a folder gets.
 */
function FolderRules({
   client,
   agentId,
   info,
   onSave,
}: {
   client: HarnessClient;
   agentId: string;
   info: AgentAccountsInfo;
   onSave: (rules: AccountRule[]) => Promise<boolean>;
}) {
   const saved = JSON.stringify(info.rules);
   const [draft, setDraft] = useState<AccountRule[]>(info.rules);
   // biome-ignore lint/correctness/useExhaustiveDependencies: `saved` stands for `info.rules`.
   useEffect(() => setDraft(info.rules), [saved]);
   const fallback = info.accounts.find((x) => x.is_default) ?? info.accounts[0];

   /** Sets the draft; saves it once every rule has a pattern. */
   const change = (next: AccountRule[]) => {
      setDraft(next);
      if (next.every((r) => r.glob.trim())) void onSave(next);
   };
   const move = (i: number, by: number) => {
      const next = [...draft];
      const [r] = next.splice(i, 1);
      if (!r) return;
      next.splice(i + by, 0, r);
      change(next);
   };
   const nameOf = (id: string) => info.accounts.find((x) => x.id === id)?.name ?? id;

   return (
      <section className="grid gap-3" aria-label="Folder rules">
         <div className="flex items-center gap-2">
            <h3 className="flex-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
               Pick the account by project folder
            </h3>
            <Button
               size="sm"
               variant="outline"
               onClick={() =>
                  setDraft([...draft, { glob: "", account_id: fallback?.id ?? "default" }])
               }
            >
               <Plus /> Add rule
            </Button>
         </div>
         <ol className="divide-y rounded-lg border">
            {draft.map((r, i) => (
               <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id; the index is their order.
                  key={i}
                  className="grid grid-cols-[1.5rem_minmax(0,1fr)_1rem_11rem_auto] items-center gap-2 px-3 py-2"
               >
                  <span className="text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                  <Input
                     key={r.glob}
                     aria-label={`Rule ${i + 1} folder pattern`}
                     className="h-8 font-mono text-xs"
                     placeholder="~/work/**"
                     defaultValue={r.glob}
                     autoFocus={!r.glob}
                     onBlur={(e) => {
                        const glob = e.target.value.trim();
                        if (glob !== r.glob)
                           change(draft.map((x, j) => (j === i ? { ...x, glob } : x)));
                     }}
                     onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                  <span aria-hidden className="text-muted-foreground">
                     →
                  </span>
                  <Select
                     value={r.account_id}
                     onValueChange={(v) =>
                        change(draft.map((x, j) => (j === i ? { ...x, account_id: v } : x)))
                     }
                  >
                     <SelectTrigger aria-label={`Rule ${i + 1} account`} className="h-8 w-full">
                        <SelectValue />
                     </SelectTrigger>
                     <SelectContent>
                        {info.accounts.map((x) => (
                           <SelectItem key={x.id} value={x.id}>
                              {x.name}
                           </SelectItem>
                        ))}
                     </SelectContent>
                  </Select>
                  <div className="flex">
                     <Button
                        size="icon"
                        variant="ghost"
                        className="size-8"
                        aria-label={`Move rule ${i + 1} up`}
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                     >
                        <ArrowUp />
                     </Button>
                     <Button
                        size="icon"
                        variant="ghost"
                        className="size-8"
                        aria-label={`Move rule ${i + 1} down`}
                        disabled={i === draft.length - 1}
                        onClick={() => move(i, 1)}
                     >
                        <ArrowDown />
                     </Button>
                     <Button
                        size="icon"
                        variant="ghost"
                        className="size-8"
                        aria-label={`Remove rule ${i + 1}`}
                        onClick={() => change(draft.filter((_, j) => j !== i))}
                     >
                        <X />
                     </Button>
                  </div>
               </li>
            ))}
            <li className="grid grid-cols-[1.5rem_minmax(0,1fr)_1rem_11rem_auto] items-center gap-2 px-3 py-2 text-muted-foreground">
               <span />
               <span>Any other folder</span>
               <span aria-hidden>→</span>
               <span className="truncate">
                  {fallback ? `Default (${fallback.name})` : "Default"}
               </span>
               <span />
            </li>
         </ol>
         <p className="text-xs text-muted-foreground">
            First match wins, else the default. You can still pick another account when you start a
            Session.
         </p>
         <RuleTester client={client} agentId={agentId} nameOf={nameOf} rules={saved} />
      </section>
   );
}

/** A folder field that shows the account the saved rules pick for it. */
function RuleTester({
   client,
   agentId,
   nameOf,
   rules,
}: {
   client: HarnessClient;
   agentId: string;
   nameOf: (id: string) => string;
   /** The saved rules (as text): a change asks again. */
   rules: string;
}) {
   const [folder, setFolder] = useState("");
   const [picked, setPicked] = useState<string | null>(null);
   const [error, setError] = useState<string | null>(null);
   const id = useId();

   // biome-ignore lint/correctness/useExhaustiveDependencies: `rules` asks again after a save.
   useEffect(() => {
      const f = folder.trim();
      if (!f) {
         setPicked(null);
         setError(null);
         return;
      }
      let live = true;
      const t = setTimeout(() => {
         client.resolveAgentAccount(agentId, f).then(
            (acc) => {
               if (!live) return;
               setPicked(acc);
               setError(null);
            },
            (e) => live && setError(errText(e)),
         );
      }, 150);
      return () => {
         live = false;
         clearTimeout(t);
      };
   }, [client, agentId, folder, rules]);

   return (
      <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
         <label htmlFor={id} className="text-muted-foreground">
            Test a folder
         </label>
         <Input
            id={id}
            className="h-8 font-mono text-xs"
            placeholder="~/work/app"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
         />
         <span />
         <p role="status" className="min-h-4 text-xs">
            {error ? (
               <span className="text-destructive">{error}</span>
            ) : (
               picked &&
               folder.trim() && (
                  <>
                     <span className="text-muted-foreground">Uses </span>
                     <span className="font-medium">{nameOf(picked)}</span>
                  </>
               )
            )}
         </p>
      </div>
   );
}
