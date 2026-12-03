import type { AccountInfo, AgentSettingsInfo, EnvVar, EnvVarView } from "@harness/api";
import {
   Button,
   Dialog,
   DialogContent,
   DialogDescription,
   DialogFooter,
   DialogHeader,
   DialogTitle,
   Input,
   Select,
   SelectContent,
   SelectItem,
   SelectTrigger,
   SelectValue,
   Switch,
   Table,
   TableBody,
   TableCell,
   TableHead,
   TableHeader,
   TableRow,
   Textarea,
} from "@harness/ui";
import { ClipboardPaste, Lock, LockOpen, Plus, Trash2 } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { ENV_NAME, looksSecret, parseDotenv } from "../dotenv";

/** Saves the whole row list; `secrets` holds new secret values by `"<account or *>/<NAME>"`. */
export type SaveEnv = (env: EnvVar[], secrets?: Record<string, string>) => Promise<boolean>;

/** The key of a secret value in `SetAgentEnv`: `*` for a row that applies to all accounts. */
export const secretSlot = (name: string, account: string | null = null) =>
   `${account ?? "*"}/${name}`;

const toRow = (r: EnvVarView): EnvVar => ({
   name: r.name,
   value: r.value,
   secret: r.secret,
   account: r.account,
});

/** A row's identity: its account and name (`secretSlot` form). */
const keyOf = (r: EnvVarView) => secretSlot(r.name, r.account);

/**
 * Rows that change at once and save one after another. Each change builds on the rows of the saves
 * before it, not on `saved` (which updates only when a save returns), so quick edits are not lost
 * and a value moved to the Keychain is the current one. A failed save drops the saves queued behind
 * it (they built on it); once none are pending, the rows are `saved` again.
 */
function useSaveQueue(saved: EnvVarView[], onSave: SaveEnv) {
   const [pending, setPending] = useState<EnvVarView[] | null>(null);
   const latest = useRef<EnvVarView[] | null>(null);
   const queue = useRef<Promise<unknown>>(Promise.resolve());
   const count = useRef(0);
   /** Bumps on a failed save: saves queued before it are skipped. */
   const run = useRef(0);
   const save = (rows: EnvVarView[], secrets?: Record<string, string>): Promise<boolean> => {
      latest.current = rows;
      setPending(rows);
      count.current++;
      const at = run.current;
      const done = queue.current.then(async () => {
         if (at !== run.current) return false;
         const ok = await onSave(rows.map(toRow), secrets).catch(() => false);
         if (!ok) run.current++;
         return ok;
      });
      queue.current = done.finally(() => {
         if (--count.current) return;
         latest.current = null;
         setPending(null);
      });
      return done;
   };
   return {
      /** What the table shows: the latest change while saves are pending. */
      rows: pending ?? saved,
      /** The rows to build the next change on. */
      latest: () => latest.current ?? saved,
      save,
   };
}

/** Why `name` cannot be added for `account` (null: all accounts), or null. */
function nameProblem(name: string, taken: EnvVarView[], account: string | null): string | null {
   if (!ENV_NAME.test(name)) return "Use letters, digits and _; do not start with a digit.";
   if (name === "PATH") return "The Harness sets PATH for its toolchain.";
   if (taken.some((r) => r.name === name && r.account === account))
      return `${name} is already set.`;
   return null;
}

/**
 * The Agent's env rows: name, value (a secret shows only that the Keychain has it), account, lock and
 * delete. Rows are saved on each change. "Add variable" and "Paste from .env" add rows. With 2+
 * accounts, "Edit values for" narrows the table to what one account gets (its rows and the rows for
 * all accounts); new rows then go to that account.
 */
export function EnvTable({
   settings: s,
   onSave,
   accounts = [],
   view: initialView = null,
}: {
   settings: AgentSettingsInfo;
   onSave: SaveEnv;
   /** The Agent's accounts: a row's scope picks one of them. */
   accounts?: AccountInfo[];
   /** The account to show first; null: every row. */
   view?: string | null;
}) {
   const sync = useSaveQueue(s.env, onSave);
   const rows = sync.rows;
   const [adding, setAdding] = useState(false);
   const [pasting, setPasting] = useState(false);
   const [wanted, setView] = useState<string | null>(initialView);
   const many = accounts.length > 1;
   // An account that was removed meanwhile: back to every row.
   const view = many && accounts.some((a) => a.id === wanted) ? wanted : null;
   const shown = rows.filter((r) => view === null || r.account === null || r.account === view);

   /** Changes the row with `key` in the latest rows (pending saves included) and saves them. */
   const edit = (
      key: string,
      change: (r: EnvVarView) => EnvVarView | null,
      secrets?: (r: EnvVarView) => Record<string, string>,
   ) => {
      const cur = sync.latest();
      const r = cur.find((x) => keyOf(x) === key);
      if (!r) return;
      const next = change(r);
      if (next === r) return;
      void sync.save(
         cur.flatMap((x) => (x !== r ? [x] : next ? [next] : [])),
         secrets?.(r),
      );
   };
   const setValue = (key: string, value: string) =>
      edit(
         key,
         (r) => {
            // An empty secret field keeps the Keychain value.
            if (r.secret) return value ? { ...r, has_value: true } : r;
            return value === r.value ? r : { ...r, value };
         },
         (r) => (r.secret ? { [secretSlot(r.name, r.account)]: value } : {}),
      );
   // A plain value moves into the Keychain; a secret's value is not shown, so it starts empty.
   const toggleSecret = (key: string) =>
      edit(
         key,
         (r) => ({ ...r, secret: !r.secret, value: "", has_value: r.secret || !!r.value }),
         (r) => (!r.secret && r.value ? { [secretSlot(r.name, r.account)]: r.value } : {}),
      );
   const remove = (key: string) => edit(key, () => null);
   // A secret's value is kept per account: under the new scope it starts empty.
   const setScope = (key: string, account: string | null) =>
      edit(key, (r) => (r.account === account ? r : { ...r, account, has_value: !r.secret }));

   return (
      <section className="grid gap-3" aria-label="Environment variables">
         <div className="flex items-center gap-2">
            <h3 className="flex-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
               Environment variables
            </h3>
            {many && (
               <Select value={view ?? "*"} onValueChange={(v) => setView(v === "*" ? null : v)}>
                  <SelectTrigger aria-label="Edit values for" className="h-8 w-40">
                     <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                     <SelectItem value="*">All accounts</SelectItem>
                     {accounts.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                           {a.name}
                        </SelectItem>
                     ))}
                  </SelectContent>
               </Select>
            )}
            <Button size="sm" variant="outline" onClick={() => setPasting(true)}>
               <ClipboardPaste /> Paste from .env
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
               <Plus /> Add variable
            </Button>
         </div>

         {Object.keys(s.spec_env).length > 0 && (
            <div className="rounded-lg border px-3 py-2.5">
               <div className="text-xs text-muted-foreground">From the Agent definition</div>
               {Object.entries(s.spec_env).map(([k, v]) => (
                  <div key={k} className="truncate font-mono text-xs">
                     {k}={v}
                  </div>
               ))}
            </div>
         )}

         <div className="rounded-lg border">
            <Table>
               <TableHeader>
                  <TableRow>
                     <TableHead className="w-[32%]">Name</TableHead>
                     <TableHead>Value</TableHead>
                     <TableHead className="w-36">Account</TableHead>
                     <TableHead className="w-20" />
                  </TableRow>
               </TableHeader>
               <TableBody>
                  {shown.map((r) => (
                     <EnvRow
                        key={keyOf(r)}
                        row={r}
                        accounts={accounts}
                        taken={rows}
                        onScope={(a) => setScope(keyOf(r), a)}
                        note={
                           r.name in s.harness_env
                              ? "Overrides a Harness default"
                              : r.name in s.spec_env
                                ? "Overrides the Agent definition"
                                : null
                        }
                        onValue={(v) => setValue(keyOf(r), v)}
                        onToggleSecret={() => toggleSecret(keyOf(r))}
                        onRemove={() => remove(keyOf(r))}
                     />
                  ))}
                  {adding && (
                     <NewRow
                        rows={rows}
                        account={view}
                        onCancel={() => setAdding(false)}
                        onAdd={async (row, secret) => {
                           const ok = await sync.save(
                              [...sync.latest(), { ...row, has_value: !row.secret || !!secret }],
                              row.secret && secret
                                 ? { [secretSlot(row.name, row.account)]: secret }
                                 : {},
                           );
                           if (ok) setAdding(false);
                        }}
                     />
                  )}
                  {!shown.length && !adding && (
                     <TableRow>
                        <TableCell colSpan={4} className="text-muted-foreground">
                           {rows.length
                              ? "No variables for this account."
                              : "No variables. The Agent gets the Harness defaults."}
                        </TableCell>
                     </TableRow>
                  )}
               </TableBody>
            </Table>
         </div>
         <p className="text-xs text-muted-foreground">
            Order, last one wins: your shell → Harness defaults → the Agent definition → values for
            all accounts → values for the Session's account. Secret values stay in the Keychain.
         </p>

         <PasteDialog
            open={pasting}
            onOpenChange={setPasting}
            onAdd={(vars) => {
               const env = [...sync.latest()];
               const secrets: Record<string, string> = {};
               for (const v of vars) {
                  const i = env.findIndex((r) => r.name === v.name && (r.account ?? null) === view);
                  const secret = looksSecret(v.name) || !!env[i]?.secret;
                  const row = {
                     name: v.name,
                     value: secret ? "" : v.value,
                     secret,
                     has_value: true,
                     account: view,
                  };
                  if (secret) secrets[secretSlot(v.name, view)] = v.value;
                  if (i >= 0) env[i] = row;
                  else env.push(row);
               }
               return sync.save(env, secrets);
            }}
         />
      </section>
   );
}

function EnvRow({
   row: r,
   accounts,
   taken,
   note,
   onScope,
   onValue,
   onToggleSecret,
   onRemove,
}: {
   row: EnvVarView;
   accounts: AccountInfo[];
   /** Every row: a scope where the name is already set cannot be picked. */
   taken: EnvVarView[];
   onScope: (account: string | null) => void;
   note: string | null;
   onValue: (v: string) => void;
   onToggleSecret: () => void;
   onRemove: () => void;
}) {
   const [secret, setSecret] = useState("");
   const commit = (v: string) => {
      onValue(v);
      if (r.secret) setSecret("");
   };
   return (
      <TableRow>
         <TableCell className="align-top">
            <div className="truncate font-mono text-xs">{r.name}</div>
            {note && <div className="text-xs text-amber-700 dark:text-amber-400">{note}</div>}
         </TableCell>
         <TableCell>
            {r.secret ? (
               <Input
                  type="password"
                  aria-label={`${r.name} value`}
                  className="h-8 font-mono text-xs"
                  placeholder={r.has_value ? "•••••••• in Keychain" : "No value set"}
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  onBlur={(e) => commit(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
               />
            ) : (
               <Input
                  key={r.value}
                  aria-label={`${r.name} value`}
                  className="h-8 font-mono text-xs"
                  defaultValue={r.value}
                  onBlur={(e) => commit(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
               />
            )}
         </TableCell>
         <TableCell>
            <ScopeSelect
               label={`${r.name} account`}
               value={r.account}
               accounts={accounts}
               isTaken={(a) =>
                  a !== r.account && taken.some((x) => x.name === r.name && x.account === a)
               }
               onChange={onScope}
            />
         </TableCell>
         <TableCell>
            <div className="flex justify-end">
               <Button
                  size="icon"
                  variant="ghost"
                  className="size-8"
                  aria-label={
                     r.secret ? `Store ${r.name} as plain text` : `Store ${r.name} as a secret`
                  }
                  title={r.secret ? "Secret: kept in the Keychain" : "Plain text"}
                  onClick={onToggleSecret}
               >
                  {r.secret ? <Lock /> : <LockOpen />}
               </Button>
               <Button
                  size="icon"
                  variant="ghost"
                  className="size-8"
                  aria-label={`Remove ${r.name}`}
                  onClick={onRemove}
               >
                  <Trash2 />
               </Button>
            </div>
         </TableCell>
      </TableRow>
   );
}

/** Which account a row applies to: all of them, or one. */
function ScopeSelect({
   label,
   value,
   accounts,
   isTaken,
   onChange,
}: {
   label: string;
   value: string | null;
   accounts: AccountInfo[];
   isTaken: (account: string | null) => boolean;
   onChange: (account: string | null) => void;
}) {
   // A row of an account that is gone still shows (the core drops it with the account).
   const gone = value !== null && !accounts.some((a) => a.id === value);
   return (
      <Select value={value ?? "*"} onValueChange={(v) => onChange(v === "*" ? null : v)}>
         <SelectTrigger aria-label={label} className="h-8 w-full">
            <SelectValue />
         </SelectTrigger>
         <SelectContent>
            <SelectItem value="*" disabled={isTaken(null)}>
               All accounts
            </SelectItem>
            {accounts.map((a) => (
               <SelectItem key={a.id} value={a.id} disabled={isTaken(a.id)}>
                  {a.name}
               </SelectItem>
            ))}
            {gone && <SelectItem value={value}>{value}</SelectItem>}
         </SelectContent>
      </Select>
   );
}

function NewRow({
   rows,
   account,
   onAdd,
   onCancel,
}: {
   rows: EnvVarView[];
   /** The account it is added for; null: all accounts. */
   account: string | null;
   onAdd: (row: Omit<EnvVarView, "has_value">, secret: string) => Promise<void>;
   onCancel: () => void;
}) {
   const [name, setName] = useState("");
   const [value, setValue] = useState("");
   const [secret, setSecret] = useState(false);
   const secretId = useId();
   const problem = name ? nameProblem(name.trim(), rows, account) : null;
   const add = () => {
      const n = name.trim();
      if (!n || nameProblem(n, rows, account)) return;
      void onAdd({ name: n, value: secret ? "" : value, secret, account }, value);
   };
   return (
      <TableRow>
         <TableCell className="align-top">
            <Input
               autoFocus
               aria-label="New variable name"
               placeholder="NAME"
               className="h-8 font-mono text-xs"
               value={name}
               onChange={(e) => {
                  setName(e.target.value);
                  if (looksSecret(e.target.value)) setSecret(true);
               }}
               onKeyDown={(e) => e.key === "Enter" && add()}
            />
            {problem && <div className="mt-1 text-xs text-destructive">{problem}</div>}
         </TableCell>
         <TableCell className="align-top">
            <Input
               type={secret ? "password" : "text"}
               aria-label="New variable value"
               placeholder="value"
               className="h-8 font-mono text-xs"
               value={value}
               onChange={(e) => setValue(e.target.value)}
               onKeyDown={(e) => e.key === "Enter" && add()}
            />
         </TableCell>
         <TableCell className="align-top">
            <label htmlFor={secretId} className="flex h-8 items-center gap-2 text-xs">
               <Switch id={secretId} checked={secret} onCheckedChange={setSecret} />
               Secret
            </label>
         </TableCell>
         <TableCell className="align-top">
            <div className="flex justify-end gap-1">
               <Button size="sm" className="h-8" disabled={!name.trim() || !!problem} onClick={add}>
                  Add
               </Button>
               <Button size="sm" variant="ghost" className="h-8" onClick={onCancel}>
                  Cancel
               </Button>
            </div>
         </TableCell>
      </TableRow>
   );
}

function PasteDialog({
   open,
   onOpenChange,
   onAdd,
}: {
   open: boolean;
   onOpenChange: (open: boolean) => void;
   /** Resolves true when the rows are saved: the dialog closes. */
   onAdd: (vars: { name: string; value: string }[]) => Promise<boolean>;
}) {
   const [text, setText] = useState("");
   // The text can hold secrets: it is cleared on every close, so it never shows again.
   const close = () => {
      setText("");
      onOpenChange(false);
   };
   const parsed = useMemo(() => {
      const r = parseDotenv(text);
      const path = r.vars.filter((v) => v.name === "PATH");
      return {
         vars: r.vars.filter((v) => v.name !== "PATH"),
         bad: [
            ...r.bad.map((b) => `Line ${b.line}: ${b.text.trim()}`),
            ...path.map(() => "PATH is set by the Harness"),
         ],
      };
   }, [text]);
   const secrets = parsed.vars.filter((v) => looksSecret(v.name)).length;
   return (
      <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
         <DialogContent>
            <DialogHeader>
               <DialogTitle>Paste from .env</DialogTitle>
               <DialogDescription>
                  One NAME=value per line. Names with KEY, TOKEN, SECRET or PASSWORD go to the
                  Keychain. A name that is already set gets the new value.
               </DialogDescription>
            </DialogHeader>
            <Textarea
               aria-label=".env text"
               className="min-h-40 font-mono text-xs"
               placeholder={"export API_URL=https://example.test\nAPI_KEY='…'"}
               value={text}
               onChange={(e) => setText(e.target.value)}
            />
            {text.trim() && (
               <div className="grid gap-1 text-xs">
                  <p className="text-muted-foreground">
                     {parsed.vars.length} {parsed.vars.length === 1 ? "variable" : "variables"}
                     {secrets > 0 && ` · ${secrets} secret`}
                  </p>
                  {parsed.bad.length > 0 && (
                     <ul className="text-destructive" aria-label="Lines that are skipped">
                        {parsed.bad.map((b) => (
                           <li key={b} className="truncate font-mono">
                              {b}
                           </li>
                        ))}
                     </ul>
                  )}
               </div>
            )}
            <DialogFooter>
               <Button variant="outline" onClick={close}>
                  Cancel
               </Button>
               <Button
                  disabled={!parsed.vars.length}
                  onClick={() => void onAdd(parsed.vars).then((ok) => ok && close())}
               >
                  Add {parsed.vars.length || ""}
               </Button>
            </DialogFooter>
         </DialogContent>
      </Dialog>
   );
}
