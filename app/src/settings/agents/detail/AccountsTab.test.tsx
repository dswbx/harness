import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsPanel } from "../../AgentsPanel";

afterEach(cleanup);

async function setup(seed?: (t: MockTransport) => void) {
   const transport = new MockTransport([], [{ id: "chat", name: "Chat", version: "1.0.0" }]);
   transport.seedAgents("demo");
   seed?.(transport);
   const client = new HarnessClient(transport);
   const onOpenSession = vi.fn();
   const spies = {
      save: vi.spyOn(client, "saveAgentAccount"),
      remove: vi.spyOn(client, "removeAgentAccount"),
      rules: vi.spyOn(client, "setAccountRules"),
      resolve: vi.spyOn(client, "resolveAgentAccount"),
      quick: vi.spyOn(client, "createQuickSession"),
   };
   render(
      <TooltipProvider>
         <AgentsPanel
            client={client}
            target={{ agentId: "claude-acp", tab: "accounts" }}
            onOpenSession={onOpenSession}
         />
      </TooltipProvider>,
   );
   await screen.findByRole("listitem", { name: "Work" });
   return { client, onOpenSession, ...spies };
}

const card = (name: string) => screen.getByRole("listitem", { name });

const openMenu = (name: string) =>
   fireEvent.pointerDown(within(card(name)).getByRole("button", { name: `${name} actions` }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
   });

describe("AccountsTab", () => {
   it("cards show the default, sign-in state and config folder; the tab counts them", async () => {
      await setup();
      expect(screen.getByRole("tab", { name: /Accounts/ }).textContent).toContain("2");
      const work = card("Work");
      expect(within(work).getByText("Signed in as work@example.com · Acme")).toBeTruthy();
      expect(within(work).getByText("Managed by Harness")).toBeTruthy();
      expect(within(work).queryByText("Default")).toBeNull();
      expect(within(work).queryByRole("button", { name: /Sign in/ })).toBeNull();
      const personal = card("Personal");
      expect(within(personal).getByText("Default")).toBeTruthy();
      expect(within(personal).getByText("Needs sign-in · me@example.com")).toBeTruthy();
      expect(within(personal).getByText("Shared with the terminal CLI")).toBeTruthy();
      expect(within(personal).getByRole("button", { name: /Sign in/ })).toBeTruthy();
   });

   it("the identity line: how it signs in without an email, nothing extra when not known", async () => {
      await setup((t) => {
         t.accounts.identity.set("claude-acp/work", { method: "API key" });
         t.accounts.identity.delete("claude-acp/personal");
      });
      expect(within(card("Work")).getByText("Signed in with API key")).toBeTruthy();
      expect(within(card("Personal")).getByText("Needs sign-in")).toBeTruthy();
   });

   it("Add account saves the name and a new managed folder", async () => {
      const { save } = await setup();
      fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
      const form = screen.getByRole("form", { name: "New account" });
      fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), {
         target: { value: "Side project" },
      });
      fireEvent.click(within(form).getByRole("button", { name: /Add account/ }));
      await waitFor(() =>
         expect(save).toHaveBeenCalledWith("claude-acp", {
            name: "Side project",
            home: { type: "managed" },
         }),
      );
      expect(await screen.findByRole("listitem", { name: "Side project" })).toBeTruthy();
      expect(screen.queryByRole("form", { name: "New account" })).toBeNull();
   });

   it("an existing folder is saved as a folder home", async () => {
      const { save } = await setup();
      fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
      const form = screen.getByRole("form", { name: "New account" });
      fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), {
         target: { value: "Team" },
      });
      fireEvent.click(within(form).getByRole("radio", { name: "Existing folder" }));
      fireEvent.change(within(form).getByRole("textbox", { name: "Folder" }), {
         target: { value: "~/team-home" },
      });
      fireEvent.click(within(form).getByRole("button", { name: /Add account/ }));
      await waitFor(() =>
         expect(save).toHaveBeenCalledWith("claude-acp", {
            name: "Team",
            home: { type: "folder", path: "~/team-home" },
         }),
      );
   });

   it("the rule tester shows the account the rules pick", async () => {
      const { resolve } = await setup();
      const field = screen.getByRole("textbox", { name: "Test a folder" });
      const status = () => within(screen.getByRole("region", { name: "Folder rules" }));
      fireEvent.change(field, { target: { value: "~/work/app" } });
      await waitFor(() => expect(resolve).toHaveBeenCalledWith("claude-acp", "~/work/app"));
      await waitFor(() => expect(status().getByRole("status").textContent).toBe("Uses Work"));
      fireEvent.change(field, { target: { value: "~/elsewhere" } });
      await waitFor(() => expect(status().getByRole("status").textContent).toBe("Uses Personal"));
   });

   it("a new rule saves once it has a pattern", async () => {
      const { rules } = await setup();
      fireEvent.click(screen.getByRole("button", { name: /Add rule/ }));
      expect(rules).not.toHaveBeenCalled();
      const glob = screen.getByRole("textbox", { name: "Rule 2 folder pattern" });
      fireEvent.change(glob, { target: { value: "~/side/**" } });
      fireEvent.blur(glob);
      await waitFor(() =>
         expect(rules).toHaveBeenCalledWith("claude-acp", [
            { glob: "~/work/**", account_id: "work" },
            { glob: "~/side/**", account_id: "personal" },
         ]),
      );
      fireEvent.click(screen.getByRole("button", { name: "Move rule 2 up" }));
      await waitFor(() =>
         expect(rules).toHaveBeenLastCalledWith("claude-acp", [
            { glob: "~/side/**", account_id: "personal" },
            { glob: "~/work/**", account_id: "work" },
         ]),
      );
   });

   it("Remove shows the core's refusal while a Session uses the account", async () => {
      const { client, remove } = await setup();
      await client.createQuickSession({
         agentId: "claude-acp",
         frontendId: "chat",
         accountId: "work",
      });
      openMenu("Work");
      fireEvent.click(await screen.findByRole("menuitem", { name: /Remove/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
      await waitFor(() => expect(remove).toHaveBeenCalledWith("claude-acp", "work"));
      expect((await screen.findByRole("alert")).textContent).toContain("use this account");
      // Still listed (behind the open dialog).
      expect(screen.getByRole("listitem", { name: "Work", hidden: true })).toBeTruthy();
   });

   it("Sign in starts a Quick Session on that account and opens it", async () => {
      const { quick, onOpenSession } = await setup();
      fireEvent.click(within(card("Personal")).getByRole("button", { name: /Sign in/ }));
      await waitFor(() => expect(onOpenSession).toHaveBeenCalled());
      expect(quick).toHaveBeenCalledWith(
         expect.objectContaining({
            agentId: "claude-acp",
            frontendId: "chat",
            accountId: "personal",
         }),
      );
      expect(onOpenSession).toHaveBeenCalledWith(await quick.mock.results[0]!.value);
   });
});
