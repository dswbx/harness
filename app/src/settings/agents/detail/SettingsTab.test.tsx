import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsTab } from "./SettingsTab";

afterEach(cleanup);

async function setup({ withAccounts = false, envAccount = null as string | null } = {}) {
   const transport = new MockTransport([], []);
   transport.seedAgents("demo");
   const client = new HarnessClient(transport);
   const agent = (await client.listAgents()).find((a) => a.id === "claude-acp")!;
   const accounts = withAccounts
      ? (await client.listAgentAccounts()).find((x) => x.agent_id === "claude-acp")!.accounts
      : undefined;
   const setOptions = vi.spyOn(client, "setAgentOptions");
   const setEnv = vi.spyOn(client, "setAgentEnv");
   const restart = vi.spyOn(client, "restartAgentProcesses");
   render(
      <TooltipProvider>
         <SettingsTab client={client} agent={agent} accounts={accounts} envAccount={envAccount} />
      </TooltipProvider>,
   );
   await screen.findByRole("region", { name: "Environment variables" });
   return { client, setOptions, setEnv, restart };
}

const rowOf = (name: string) => screen.getByText(name, { selector: "div" }).closest("tr")!;

describe("SettingsTab", () => {
   it("a switch writes the option; Reset goes back to the default", async () => {
      const { setOptions } = await setup();
      const group = screen.getByRole("region", { name: "Experimental" });
      fireEvent.click(within(group).getByRole("switch", { name: /Agent teams/ }));
      await waitFor(() =>
         expect(setOptions).toHaveBeenCalledWith("claude-acp", { agent_teams: "1" }),
      );
      fireEvent.click(await within(group).findByRole("button", { name: "Reset Agent teams" }));
      await waitFor(() =>
         expect(setOptions).toHaveBeenLastCalledWith("claude-acp", { agent_teams: null }),
      );
      expect(await within(group).findByText("Default")).toBeTruthy();
   });

   it("a number option saves on blur; a bad one shows the error", async () => {
      const { setOptions } = await setup();
      const input = screen.getByRole("textbox", { name: /Max output tokens/ });
      fireEvent.change(input, { target: { value: "4000" } });
      fireEvent.blur(input);
      await waitFor(() =>
         expect(setOptions).toHaveBeenCalledWith("claude-acp", { max_output_tokens: "4000" }),
      );
      const again = screen.getByRole("textbox", { name: /Max output tokens/ });
      fireEvent.change(again, { target: { value: "lots" } });
      fireEvent.blur(again);
      expect((await screen.findByRole("alert")).textContent).toContain("not a valid value");
   });

   it("a number outside its bounds is refused; a select and a JSON key show their parts", async () => {
      await setup();
      const input = screen.getByRole("textbox", { name: /Auto-compact at/ });
      expect(input.getAttribute("title")).toBe("1 – 100");
      fireEvent.change(input, { target: { value: "120" } });
      fireEvent.blur(input);
      expect((await screen.findByRole("alert")).textContent).toContain("not a valid value");
      const select = screen.getByRole("combobox", { name: /Helper model/ });
      expect(select.textContent).toContain("Default");
      expect(screen.getByText("EXAMPLE_CONFIG › web.lookup = true")).toBeTruthy();
   });

   it("a secret shows only that it is set; a new value goes to the Keychain, not the row", async () => {
      const { setEnv } = await setup();
      const value = within(rowOf("EXAMPLE_API_TOKEN")).getByLabelText("EXAMPLE_API_TOKEN value");
      expect((value as HTMLInputElement).value).toBe("");
      expect(value.getAttribute("placeholder")).toContain("in Keychain");
      fireEvent.change(value, { target: { value: "new-token" } });
      fireEvent.blur(value);
      await waitFor(() => expect(setEnv).toHaveBeenCalled());
      const [, env, secrets] = setEnv.mock.calls[0]!;
      expect(env.find((r) => r.name === "EXAMPLE_API_TOKEN")).toMatchObject({
         secret: true,
         value: "",
      });
      expect(secrets).toEqual({ "*/EXAMPLE_API_TOKEN": "new-token" });
   });

   it("a plain row becomes a secret with its value moved to the Keychain", async () => {
      const { setEnv } = await setup();
      fireEvent.click(screen.getByRole("button", { name: "Store HTTPS_PROXY as a secret" }));
      await waitFor(() => expect(setEnv).toHaveBeenCalled());
      const [, env, secrets] = setEnv.mock.calls[0]!;
      expect(env.find((r) => r.name === "HTTPS_PROXY")).toMatchObject({ secret: true, value: "" });
      expect(secrets).toEqual({ "*/HTTPS_PROXY": "http://proxy.example.test:3128" });
   });

   it("adds a variable; a bad name cannot be added", async () => {
      const { setEnv } = await setup();
      fireEvent.click(screen.getByRole("button", { name: "Add variable" }));
      const name = screen.getByRole("textbox", { name: "New variable name" });
      fireEvent.change(name, { target: { value: "PATH" } });
      expect(screen.getByText("The Harness sets PATH for its toolchain.")).toBeTruthy();
      fireEvent.change(name, { target: { value: "NODE_OPTIONS" } });
      fireEvent.change(screen.getByLabelText("New variable value"), {
         target: { value: "--max-old-space-size=4096" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      await waitFor(() => expect(setEnv).toHaveBeenCalled());
      expect(setEnv.mock.calls[0]![1].at(-1)).toEqual({
         name: "NODE_OPTIONS",
         value: "--max-old-space-size=4096",
         secret: false,
         account: null,
      });
      expect(await screen.findByText("NODE_OPTIONS", { selector: "div" })).toBeTruthy();
   });

   it("pastes a .env: secrets by name go to the Keychain, bad lines are listed", async () => {
      const { setEnv } = await setup();
      fireEvent.click(screen.getByRole("button", { name: "Paste from .env" }));
      fireEvent.change(screen.getByRole("textbox", { name: ".env text" }), {
         target: { value: "export API_URL=https://example.test\nAPI_KEY='abc'\nnope\nPATH=/x" },
      });
      const skipped = screen.getByRole("list", { name: "Lines that are skipped" });
      expect(
         within(skipped)
            .getAllByRole("listitem")
            .map((l) => l.textContent),
      ).toEqual(["Line 3: nope", "PATH is set by the Harness"]);
      fireEvent.click(screen.getByRole("button", { name: "Add 2" }));
      await waitFor(() => expect(setEnv).toHaveBeenCalled());
      const [, env, secrets] = setEnv.mock.calls[0]!;
      expect(env.filter((r) => r.name.startsWith("API_"))).toEqual([
         { name: "API_URL", value: "https://example.test", secret: false, account: null },
         { name: "API_KEY", value: "", secret: true, account: null },
      ]);
      expect(secrets).toEqual({ "*/API_KEY": "abc" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
   });

   it("the pasted text is cleared on Add and on Cancel: it never shows again", async () => {
      await setup();
      const open = () => {
         fireEvent.click(screen.getByRole("button", { name: "Paste from .env" }));
         return screen.getByRole("textbox", { name: ".env text" }) as HTMLTextAreaElement;
      };
      fireEvent.change(open(), { target: { value: "API_KEY=abc" } });
      fireEvent.click(screen.getByRole("button", { name: "Add 1" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(open().value).toBe("");
      fireEvent.change(screen.getByRole("textbox", { name: ".env text" }), {
         target: { value: "OTHER_TOKEN=xyz" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(open().value).toBe("");
   });

   it("quick changes save one after another, each on the latest rows", async () => {
      const { client, setEnv } = await setup();
      // Holds the first save until released, like a slow Keychain write.
      let release = () => {};
      const held = new Promise<void>((r) => {
         release = r;
      });
      const real = HarnessClient.prototype.setAgentEnv;
      setEnv.mockImplementationOnce(async (...args) => {
         await held;
         return real.apply(client, args);
      });
      const value = within(rowOf("HTTPS_PROXY")).getByLabelText("HTTPS_PROXY value");
      fireEvent.change(value, { target: { value: "http://new-proxy.example.test" } });
      fireEvent.blur(value);
      fireEvent.click(screen.getByRole("button", { name: "Store HTTPS_PROXY as a secret" }));
      // The lock shows at once; the second save waits for the first.
      expect(screen.getByRole("button", { name: "Store HTTPS_PROXY as plain text" })).toBeTruthy();
      await waitFor(() => expect(setEnv).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 20));
      expect(setEnv).toHaveBeenCalledTimes(1);
      release();
      await waitFor(() => expect(setEnv).toHaveBeenCalledTimes(2));
      const [, first] = setEnv.mock.calls[0]!;
      expect(first.find((r) => r.name === "HTTPS_PROXY")).toMatchObject({
         value: "http://new-proxy.example.test",
         secret: false,
      });
      // The edited value goes to the Keychain, not the old one.
      const [, env, secrets] = setEnv.mock.calls[1]!;
      expect(env.find((r) => r.name === "HTTPS_PROXY")).toMatchObject({ secret: true, value: "" });
      expect(secrets).toEqual({ "*/HTTPS_PROXY": "http://new-proxy.example.test" });
      await waitFor(async () =>
         expect(
            (await client.getAgentSettings("claude-acp")).env.find((r) => r.name === "HTTPS_PROXY"),
         ).toMatchObject({ secret: true, has_value: true }),
      );
   });

   it("a failed save drops the changes queued behind it and shows the saved rows", async () => {
      const { setEnv } = await setup();
      let fail = () => {};
      setEnv.mockImplementationOnce(
         () =>
            new Promise((_, reject) => {
               fail = () => reject(new Error("Keychain locked"));
            }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Store HTTPS_PROXY as a secret" }));
      fireEvent.click(screen.getByRole("button", { name: "Remove EXAMPLE_API_TOKEN" }));
      expect(screen.queryByText("EXAMPLE_API_TOKEN", { selector: "div" })).toBeNull();
      await waitFor(() => expect(setEnv).toHaveBeenCalledTimes(1));
      fail();
      expect((await screen.findByRole("alert")).textContent).toContain("Keychain locked");
      expect(setEnv).toHaveBeenCalledTimes(1);
      expect(await screen.findByText("EXAMPLE_API_TOKEN", { selector: "div" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Store HTTPS_PROXY as a secret" })).toBeTruthy();
   });

   it("names the stale running sessions and restarts them; a working one is skipped", async () => {
      const { restart } = await setup();
      const note = screen.getByRole("status");
      expect(note.textContent).toContain("2 running sessions keep the old values");
      fireEvent.click(within(note).getByRole("button", { name: "Restart them" }));
      await waitFor(() => expect(restart).toHaveBeenCalledWith(["mock-s1", "mock-s2"]));
      await waitFor(() =>
         expect(screen.getByRole("status").textContent).toContain(
            "1 running session keeps the old values",
         ),
      );
      expect(screen.getByRole("status").textContent).toContain("Still working, not restarted");
   });

   it("a row's account: picking one saves the row for that account", async () => {
      const { setEnv } = await setup({ withAccounts: true });
      const scope = within(rowOf("HTTPS_PROXY")).getByRole("combobox", {
         name: "HTTPS_PROXY account",
      });
      fireEvent.keyDown(scope, { key: "Enter" });
      fireEvent.click(await screen.findByRole("option", { name: "Work" }));
      await waitFor(() => expect(setEnv).toHaveBeenCalled());
      expect(setEnv.mock.calls[0]![1].find((r) => r.name === "HTTPS_PROXY")).toMatchObject({
         account: "work",
      });
   });

   it("Edit values for an account: new rows go to it, other accounts' rows are hidden", async () => {
      const { setEnv } = await setup({ withAccounts: true, envAccount: "work" });
      expect(screen.getByRole("combobox", { name: "Edit values for" }).textContent).toBe("Work");
      // Rows for all accounts apply to Work too.
      expect(rowOf("HTTPS_PROXY")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Add variable" }));
      fireEvent.change(screen.getByRole("textbox", { name: "New variable name" }), {
         target: { value: "HTTPS_PROXY" },
      });
      fireEvent.change(screen.getByLabelText("New variable value"), {
         target: { value: "http://work-proxy.example.test" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      await waitFor(() => expect(setEnv).toHaveBeenCalled());
      expect(setEnv.mock.calls[0]![1].at(-1)).toEqual({
         name: "HTTPS_PROXY",
         value: "http://work-proxy.example.test",
         secret: false,
         account: "work",
      });
   });
});
