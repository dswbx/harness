import { type SlashCommand, sameRepo } from "@harness/api";
import { type RefObject, useMemo, useRef, useState } from "react";
import { type IssueMenu, useIssueMenu } from "../issueRefs/issueMenu";
import { useIssueRefs } from "../issueRefs/issueRefs";
import { repoToken } from "../prRefs/prMenu";
import { usePrRefs } from "../prRefs/prRefs";
import { matchCommands, usedCommands, withSideThreadCommand } from "./commands";
import type { CaretToken, MenuKey, PromptEditorHandle } from "./PromptEditor";
import { type PrMenu, usePrMenu } from "./PromptMenu";

/**
 * The menus above the box (one at a time): commands for the `/` token at the caret, else PRs for the `#` token, else
 * Linear issues for a `PREFIX-` token (a configured team key). `text`: the editor's plain text. `commands`: the
 * Agent's slash commands. Escape closes a menu until its token changes.
 */
export function usePromptMenus({
   text,
   commands: agentCommands,
   threadId,
   onSideThread,
   editor,
}: {
   text: string;
   commands: SlashCommand[];
   threadId: string | null;
   onSideThread: unknown;
   editor: RefObject<PromptEditorHandle | null>;
}) {
   const [sel, setSel] = useState(0);
   // The `/`, `#` or `PREFIX-` token at the caret (for the command, PR or issue menu).
   const [token, setToken] = useState<CaretToken | null>(null);
   // The menu closed with Escape: its key (its token); a change opens it again.
   const [closedAt, setClosedAt] = useState<string | null>(null);
   const commands = useMemo(
      () => (threadId || !onSideThread ? agentCommands : withSideThreadCommand(agentCommands)),
      [agentCommands, threadId, onSideThread],
   );
   const slash = token?.text.startsWith("/") ? token.text : "";
   const all = useMemo(() => matchCommands(commands, slash), [commands, slash]);
   const used = useMemo(() => usedCommands(commands, text), [commands, text]);
   const refs = usePrRefs();
   const prMenu = usePrMenu(all.length || slash ? null : (token?.text ?? null), refs);
   const issueRefs = useIssueRefs();
   const issueMenu = useIssueMenu(all.length || slash ? null : (token?.text ?? null), issueRefs);
   // One menu at a time: "/" commands, else PRs for a `#` token, else issues for a `PREFIX-` token.
   const menu:
      | { kind: "slash"; key: string; items: SlashCommand[] }
      | { kind: "pr"; key: string; menu: PrMenu }
      | { kind: "issue"; key: string; menu: IssueMenu }
      | null = all.length
      ? { kind: "slash", key: `/${token!.nodeKey}:${token!.start}:${slash}`, items: all }
      : prMenu && token
        ? { kind: "pr", key: `#${token.nodeKey}:${token.start}:${token.text}`, menu: prMenu }
        : issueMenu && token
          ? {
               kind: "issue",
               key: `-${token.nodeKey}:${token.start}:${token.text}`,
               menu: issueMenu,
            }
          : null;
   const open = menu && closedAt !== menu.key ? menu : null;
   const count = !open
      ? 0
      : open.kind === "slash"
        ? open.items.length
        : open.kind === "pr"
          ? open.menu.rows.length
          : open.menu.issues.length;
   const index = Math.min(sel, Math.max(0, count - 1));

   // A command replaces the `/` token at the caret, wherever it is in the text.
   const pick = (c: SlashCommand) =>
      token && editor.current?.replaceToken(token, { text: `/${c.name} ` });
   // A PR becomes a chip (`#N` in the Session's repo, else `owner/repo#N`); a repo turns the token into `owner/repo#`.
   const pickPr = (i: number) => {
      const row = open?.kind === "pr" ? open.menu.rows[i] : undefined;
      if (!row || !token) return;
      if (row.kind === "repo")
         return editor.current?.replaceToken(token, { text: repoToken(row.hit) });
      const key = { repo: row.pr.repo, number: row.pr.number };
      const own = refs?.ctx.sessionRepo && sameRepo(refs.ctx.sessionRepo, key.repo);
      editor.current?.replaceToken(token, {
         pr: key,
         typed: own ? `#${key.number}` : `${key.repo.owner}/${key.repo.name}#${key.number}`,
      });
   };
   // An issue replaces the whole `PREFIX-query` token with its chip (it sends the issue's URL).
   const pickIssue = (i: number) => {
      const issue = open?.kind === "issue" ? open.menu.issues[i] : undefined;
      if (!issue || !token) return;
      editor.current?.replaceToken(token, { issue: { key: issue.identifier, url: issue.url } });
   };
   const onMenuKey = (k: MenuKey) => {
      if (!open) return;
      if (k === "down") setSel((index + 1) % count);
      else if (k === "up") setSel((index + count - 1) % count);
      else if (k === "close") setClosedAt(open.key);
      else if (open.kind === "slash") pick(open.items[index]!);
      else if (open.kind === "pr") pickPr(index);
      else pickIssue(index);
   };
   // Set when a chip became text: the next token (the chip's typed text) keeps its menu closed, as after Escape.
   const unchipped = useRef(false);
   const onUnchip = () => {
      unchipped.current = true;
   };
   const onToken = (t: CaretToken | null) => {
      if (unchipped.current) {
         unchipped.current = false;
         if (t) setClosedAt(`${t.text.includes("#") ? "#" : "-"}${t.nodeKey}:${t.start}:${t.text}`);
      }
      setToken((cur) =>
         cur?.text === t?.text && cur?.start === t?.start && cur?.nodeKey === t?.nodeKey ? cur : t,
      );
   };
   /** The editor's text changed to `t`: a new text starts at the first row, with the menu open. */
   const onTextChange = (t: string) => {
      if (t !== text) {
         setSel(0);
         setClosedAt(null);
      }
   };
   return {
      open,
      count,
      index,
      used,
      refs,
      setSel,
      pick,
      pickPr,
      pickIssue,
      onMenuKey,
      onToken,
      onTextChange,
      onUnchip,
   };
}
