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
import { useId, useMemo, useState } from "react";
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
   const rows = s.env;
   const list = () => rows.map(toRow);
   const [adding, setAdding] = useState(false);
   const [pasting, setPasting] = useState(false);
   const [wanted, setView] = useState<string | null>(initialView);
   const many = accounts.length > 1;
   // An account that was removed meanwhile: back to every row.
   const view = many && accounts.some((a) => a.id === wanted) ? wanted : null;
   const shown = rows
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => view === null || r.account === null || r.account === view);

   const setValue = (i: number, value: string) => {
      const r = rows[i];
      if (!r) return;
      if (r.secret) {
         if (value) void onSave(list(), { [secretSlot(r.name, r.account)]: value });
         return;
      }
      if (value !== r.value) void onSave(list().map((x, j) => (j === i ? { ...x, value } : x)));
   };
   const toggleSecret = (i: number) => {
      const r = rows[i];
      if (!r) return;
      const env = list().map((x, j) => (j === i ? { ...x, secret: !r.secret, value: "" } : x));
      // A plain value moves into the Keychain; a secret's value is not shown, so it starts empty.
      void onSave(env, !r.secret && r.value ? { [secretSlot(r.name, r.account)]: r.value } : {});
   };
   const remove = (i: number) => void onSave(list().filter((_, j) => j !== i));
   const setScope = (i: number, account: string | null) => {
      const r = rows[i];
      if (!r || r.account === account) return;
      // A secret's value is kept per account: under the new scope it starts empty.
      void onSave(list().map((x, j) => (j === i ? { ...x, account } : x)));
   };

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
                  {shown.map(({ r, i }) => (
                     <EnvRow
                        key={`${r.account ?? "*"}/${r.name}`}
                        row={r}
                        accounts={accounts}
                        taken={rows}
                        onScope={(a) => setScope(i, a)}
                        note={
                           r.name in s.harness_env
                              ? "Overrides a Harness default"
                              : r.name in s.spec_env
                                ? "Overrides the Agent definition"
                                : null
                        }
                        onValue={(v) => setValue(i, v)}
                        onToggleSecret={() => toggleSecret(i)}
                        onRemove={() => remove(i)}
                     />
                  ))}
                  {adding && (
                     <NewRow
                        rows={rows}
                        account={view}
                        onCancel={() => setAdding(false)}
                        onAdd={async (row, secret) => {
                           const ok = await onSave(
                              [...list(), row],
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
            onAdd={async (vars) => {
               const env = list();
               const secrets: Record<string, string> = {};
               for (const v of vars) {
                  const i = env.findIndex((r) => r.name === v.name && (r.account ?? null) === view);
                  const secret = looksSecret(v.name) || !!env[i]?.secret;
                  const row = { name: v.name, value: secret ? "" : v.value, secret, account: view };
                  if (secret) secrets[secretSlot(v.name, view)] = v.value;
                  if (i >= 0) env[i] = row;
                  else env.push(row);
               }
               if (await onSave(env, secrets)) setPasting(false);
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
   onAdd: (row: EnvVar, secret: string) => Promise<void>;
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
   onAdd: (vars: { name: string; value: string }[]) => Promise<void>;
}) {
   const [text, setText] = useState("");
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
      <Dialog
         open={open}
         onOpenChange={(o) => {
            onOpenChange(o);
            if (!o) setText("");
         }}
      >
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
               <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
               </Button>
               <Button disabled={!parsed.vars.length} onClick={() => void onAdd(parsed.vars)}>
                  Add {parsed.vars.length || ""}
               </Button>
            </DialogFooter>
         </DialogContent>
      </Dialog>
   );
}
