import { type AttachmentInput, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from "lexical";
import { afterEach, describe, expect, it, vi } from "vitest";
import { $createIssueRefNode } from "../issueRefs/IssueRefNode";
import { IssueRefProvider } from "../issueRefs/issueRefs";
import { initialState } from "../state/draft";
import { PromptBox } from "./PromptBox";

afterEach(() => {
   cleanup();
   vi.restoreAllMocks();
});

/** The browser mock: Linear connected, issue context on, a made-up issue `HAR-42`. */
async function setup() {
   const api = new HarnessClient(new MockTransport([], [])).sessionApi(
      `issue-context-${crypto.randomUUID()}`,
   );
   const prompt = vi.spyOn(api, "prompt").mockResolvedValue();
   render(
      <TooltipProvider>
         <IssueRefProvider api={api}>
            <PromptBox api={api} state={initialState()} />
         </IssueRefProvider>
      </TooltipProvider>,
   );
   const box = await screen.findByRole("textbox", { name: "Message" });
   const editor = (box as unknown as { __lexicalEditor: LexicalEditor }).__lexicalEditor;
   await act(async () => {
      editor.update(
         () => {
            const p = $createParagraphNode().append(
               $createTextNode("look at "),
               $createIssueRefNode("HAR-42", "HAR-42"),
               $createTextNode(" please"),
            );
            $getRoot().clear().append(p);
            p.selectEnd();
         },
         { discrete: true },
      );
   });
   return { api, prompt };
}
const names = (inputs: AttachmentInput[] | undefined) =>
   (inputs ?? []).map((a) => ("name" in a ? a.name : null));

describe("PromptBox issue context", () => {
   it("shows the issue context and sends it as linear-issues.md", async () => {
      const { prompt } = await setup();
      await screen.findByText("Issue context: HAR-42", undefined, { timeout: 3000 });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(prompt).toHaveBeenCalled());
      const [text, inputs] = prompt.mock.calls[0]!;
      expect(text).toBe("look at HAR-42 please");
      expect(names(inputs)).toEqual(["linear-issues.md"]);
      const data = (inputs![0] as { data: string }).data;
      expect(
         new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0))),
      ).toContain("## HAR-42: ");
   });

   it("removed from the box, it is not sent", async () => {
      const { prompt } = await setup();
      await screen.findByText("Issue context: HAR-42", undefined, { timeout: 3000 });
      fireEvent.click(screen.getByRole("button", { name: "Don't send issue context" }));
      expect(screen.queryByText("Issue context: HAR-42")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(prompt).toHaveBeenCalled());
      expect(names(prompt.mock.calls[0]![1])).toEqual([]);
   });
});
