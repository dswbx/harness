import type { AccountInfo, AgentAccountsInfo, AgentInfo } from "@harness/api";
import { describe, expect, it } from "vitest";
import {
   choiceKey,
   choiceRows,
   currentKey,
   parseChoice,
   switchEntries,
   validAccount,
} from "./agentChoices";

const agent = (id: string, name: string) => ({ id, name }) as AgentInfo;
const acct = (id: string, name: string, o: Partial<AccountInfo> = {}) =>
   ({ id, name, is_default: false, implicit: false, ...o }) as AccountInfo;

const agents = [agent("one", "Alpha"), agent("two", "Beta"), agent("three", "Gamma")];
const accounts = [
   {
      agent_id: "one",
      accounts: [acct("default", "Default", { is_default: true, implicit: true })],
   },
   {
      agent_id: "two",
      accounts: [acct("work", "Work"), acct("home", "Home", { is_default: true })],
   },
   { agent_id: "three", accounts: [acct("lab", "Lab", { is_default: true })] },
] as AgentAccountsInfo[];

describe("agent choices", () => {
   it("keys: the Agent id alone, or with the account after a NUL", () => {
      expect(choiceKey("two", "work")).toBe("two\u0000work");
      expect(choiceKey("one")).toBe("one");
      expect(parseChoice("two\u0000work")).toEqual({ agentId: "two", accountId: "work" });
      expect(parseChoice("one")).toEqual({ agentId: "one", accountId: null });
   });

   it("2+ accounts: a group first, one row per account; then single rows", () => {
      const rows = choiceRows(agents, accounts);
      expect(rows.map((r) => [r.key, r.group, r.name])).toEqual([
         ["two\u0000work", "Beta", "Work"],
         ["two\u0000home", "Beta", "Home"],
         ["one", undefined, "Alpha"],
         ["three", undefined, "Gamma · Lab"],
      ]);
   });

   it("an Agent whose accounts are not known is a single row by its name", () => {
      expect(choiceRows([agent("x", "Xi")], []).map((r) => [r.key, r.name, r.account])).toEqual([
         ["x", "Xi", null],
      ]);
   });

   it("menu entries carry the group only for grouped rows", () => {
      expect(switchEntries(choiceRows(agents, accounts))).toEqual([
         { id: "two\u0000work", name: "Work", group: "Beta" },
         { id: "two\u0000home", name: "Home", group: "Beta" },
         { id: "one", name: "Alpha" },
         { id: "three", name: "Gamma · Lab" },
      ]);
   });

   it("current key and account check fall back to the default account", () => {
      expect(currentKey(accounts, "two", "work")).toBe("two\u0000work");
      expect(currentKey(accounts, "two", null)).toBe("two\u0000home");
      expect(currentKey(accounts, "two", "gone")).toBe("two\u0000home");
      expect(currentKey(accounts, "three", "lab")).toBe("three");
      expect(validAccount(accounts, "three", "gone")).toBe("lab");
      expect(validAccount([], "three", "lab")).toBeNull();
   });
});
