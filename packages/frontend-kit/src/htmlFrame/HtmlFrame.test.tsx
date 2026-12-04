import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => vi.fn());
vi.mock("@harness/api", async (orig) => ({
   ...(await orig<typeof import("@harness/api")>()),
   openExternalUrl: opened,
}));

import { HtmlFrame, NoOpenFrame } from "./HtmlFrame";

afterEach(() => {
   cleanup();
   opened.mockClear();
});

const props = {
   html: "<p>hi</p>",
   state: null,
   patch: async () => {},
   send: async () => {},
   run: async () => {},
   checkActions: () => null,
};

/** A message the frame's own window sends to the host. */
function fromFrame(data: unknown) {
   const frame = document.querySelector("iframe");
   window.dispatchEvent(
      new MessageEvent("message", { data, source: frame?.contentWindow ?? null }),
   );
}

describe("HtmlFrame: open", () => {
   it("opens an http link the frame asks for", () => {
      render(<HtmlFrame {...props} />);
      fromFrame({ type: "open", url: "https://example.com" });
      expect(opened).toHaveBeenCalledWith("https://example.com");
   });

   it("inside NoOpenFrame (a read-only preview): opens nothing", () => {
      render(
         <NoOpenFrame.Provider value>
            <HtmlFrame {...props} />
         </NoOpenFrame.Provider>,
      );
      fromFrame({ type: "open", url: "https://example.com" });
      expect(opened).not.toHaveBeenCalled();
   });
});
