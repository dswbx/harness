import { HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import {
   $createParagraphNode,
   $createTextNode,
   $getRoot,
   $getSelection,
   KEY_BACKSPACE_COMMAND,
   KEY_ENTER_COMMAND,
   KEY_ESCAPE_COMMAND,
   type LexicalCommand,
   type LexicalEditor,
} from "lexical";
import { afterEach, describe, expect, it } from "vitest";
import { IssueRefProvider } from "../issueRefs/issueRefs";
import { initialState } from "../state/draft";
import { PromptBox } from "./PromptBox";

afterEach(cleanup);

/** The browser mock: Linear connected, prefixes `HAR`, made-up issues HAR-42, HAR-480, HAR-482, HAR-487, ... */
async function setup() {
   const api = new HarnessClient(new MockTransport([], [])).sessionApi(
      `issue-menu-${crypto.randomUUID()}`,
   );
   render(
      <TooltipProvider>
         <IssueRefProvider api={api}>
            <PromptBox api={api} state={initialState()} />
         </IssueRefProvider>
      </TooltipProvider>,
   );
   const box = await screen.findByRole("textbox", { name: "Message" });
   const editor = (box as unknown as { __lexicalEditor: LexicalEditor }).__lexicalEditor;
   // Wait for the Linear status (connected, prefixes): a typed key then chips.
   await act(async () => {
      editor.update(() => {
         $getRoot()
            .clear()
            .append($createParagraphNode().append($createTextNode("HAR-42")));
         $getRoot().selectEnd();
      });
   });
   await act(async () => void editor.update(() => $getSelection()!.insertText(" ")));
   await waitFor(() => expect(box.querySelector("[data-issue-chip]")).not.toBeNull(), {
      timeout: 3000,
   });
   /** Replace the content with `text`, caret at its end. */
   const set = (text: string) =>
      act(async () =>
         editor.update(
            () => {
               $getRoot()
                  .clear()
                  .append($createParagraphNode().append($createTextNode(text)));
               $getRoot().selectEnd();
            },
            { discrete: true },
         ),
      );
   const type = (text: string) =>
      act(async () => editor.update(() => $getSelection()!.insertText(text), { discrete: true }));
   const press = (cmd: LexicalCommand<KeyboardEvent> | LexicalCommand<KeyboardEvent | null>) =>
      act(
         async () =>
            void editor.dispatchCommand(
               cmd as LexicalCommand<KeyboardEvent>,
               new KeyboardEvent("keydown"),
            ),
      );
   const menu = () => screen.queryByRole("listbox", { name: "Linear issues" });
   const keys = () =>
      within(screen.getByRole("listbox", { name: "Linear issues" }))
         .getAllByRole("option")
         .map((o) => o.textContent?.match(/[A-Z]+-\d+/)?.[0]);
   const shape = () => box.textContent;
   return { editor, box, set, type, press, menu, keys, shape };
}

/** Waits long enough for a search to have gone out and come back (typing pause 150 ms). */
const settle = () => act(() => new Promise((r) => setTimeout(r, 300)));

describe("PromptBox issue menu", () => {
   it("`PREFIX-` lists the team's issues: assigned first, other teams left out", async () => {
      const t = await setup();
      await t.set("fix HAR-");
      await waitFor(() => expect(t.keys()).toEqual(["HAR-42", "HAR-480", "HAR-482"]), {
         timeout: 3000,
      });
      expect(screen.getByText("Linear issues · HAR")).toBeTruthy();
   });

   it("lower case, an unconfigured prefix, no word boundary or `#` open no issue menu", async () => {
      const t = await setup();
      for (const text of ["har-", "OPS-", "XHAR-", "#"]) {
         await t.set(text);
         await settle();
         expect(t.menu(), text).toBeNull();
      }
   });

   it("digits narrow to keys that start with them, and look the exact key up", async () => {
      const t = await setup();
      await t.set("HAR-48");
      await waitFor(() => expect(t.keys()).toEqual(["HAR-480", "HAR-482"]), { timeout: 3000 });
      await t.type("7");
      await waitFor(() => expect(t.keys()).toEqual(["HAR-487"]), { timeout: 3000 });
      expect(screen.getByText("by number")).toBeTruthy();
   });

   it("text after the dash searches, kept to the team", async () => {
      const t = await setup();
      await t.set("HAR-worktree");
      await waitFor(() => expect(t.keys()).toEqual(["HAR-480", "HAR-482"]), { timeout: 3000 });
      // Only OPS-7 has "signing" in its title.
      await t.set("HAR-signing");
      await settle();
      expect(t.menu()).toBeNull();
   });

   it("Enter replaces the whole token with an issue chip", async () => {
      const t = await setup();
      await t.set("see HAR-48");
      await waitFor(() => expect(t.keys()).toEqual(["HAR-480", "HAR-482"]), { timeout: 3000 });
      await t.press(KEY_ENTER_COMMAND);
      const chips = t.box.querySelectorAll("[data-issue-chip]");
      expect(chips).toHaveLength(1);
      expect(chips[0]!.textContent).toContain("HAR-480");
      expect(t.shape()).not.toContain("HAR-48 ");
      expect(t.menu()).toBeNull();
   });

   it("Backspace turning a picked chip back into text does not reopen the menu", async () => {
      const t = await setup();
      await t.set("see HAR-48");
      await waitFor(() => expect(t.keys()).toEqual(["HAR-480", "HAR-482"]), { timeout: 3000 });
      await t.press(KEY_ENTER_COMMAND);
      expect(t.box.querySelectorAll("[data-issue-chip]")).toHaveLength(1);
      // Remove the space the pick added, then Backspace un-chips.
      await act(async () =>
         t.editor.update(
            () => {
               const chip = $getRoot().getAllTextNodes()[0]!.getNextSibling()!;
               chip.getNextSibling()?.remove();
               chip.selectNext(0, 0);
            },
            { discrete: true },
         ),
      );
      await t.press(KEY_BACKSPACE_COMMAND);
      expect(t.box.querySelectorAll("[data-issue-chip]")).toHaveLength(0);
      expect(t.shape()).toContain("HAR-480");
      await settle();
      expect(t.menu()).toBeNull();
      // Changing the token opens it again.
      await t.type("1");
      await waitFor(() => expect(t.menu()).not.toBeNull(), { timeout: 3000 });
   });

   it("Escape closes and keeps the text; a space closes it too", async () => {
      const t = await setup();
      await t.set("HAR-");
      await waitFor(() => expect(t.keys()).toHaveLength(3), { timeout: 3000 });
      await t.press(KEY_ESCAPE_COMMAND);
      expect(t.menu()).toBeNull();
      expect(t.shape()).toBe("HAR-");
      await t.type("4");
      await waitFor(() => expect(t.menu()).not.toBeNull(), { timeout: 3000 });
      await t.type(" ");
      expect(t.menu()).toBeNull();
   });
});
