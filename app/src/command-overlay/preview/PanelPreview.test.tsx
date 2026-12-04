import type { HarnessClient, PanelPreviewProps } from "@harness/api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { OverlayHit } from "../types";
import { PanelPreview } from "./PanelPreview";

afterEach(cleanup);

const FILE = "# Port map\n\nintro line\n\n| app | port |\n";

const client = (files: Record<string, string>) =>
   ({
      sessionApi: () => ({
         panelSourceRead: async (name: string) => {
            const content = files[name];
            if (content === undefined) throw new Error("no such file");
            return { content, hash: "h", mtime_ms: 1 };
         },
      }),
   }) as unknown as HarnessClient;

const hit = (path: string) => ({ sessionId: "s1", path }) as OverlayHit;

/** Stands in for a Frontend's `PanelPreview`. */
const Rendered = ({ path }: PanelPreviewProps) => <p data-testid="rendered">Rendered {path}</p>;

const preview = (files: Record<string, string>, withRendered: boolean, path = "ports.md") =>
   render(
      <PanelPreview
         hit={hit(path)}
         client={client(files)}
         query="port"
         sessionTitle="Ports"
         Rendered={withRendered ? Rendered : undefined}
      />,
   );

describe("PanelPreview", () => {
   // First: the mode picked last carries over to the next preview.
   it("shows Rendered by default with a switch; Source shows raw lines with marks", async () => {
      const { container } = preview({ "ports.md": FILE }, true);
      expect((await screen.findByTestId("rendered")).textContent).toBe("Rendered ports.md");
      expect(screen.getByRole("radio", { name: "Rendered" }).getAttribute("data-state")).toBe("on");
      expect(container.textContent).not.toContain("intro line");
      await act(async () => {
         fireEvent.click(screen.getByRole("radio", { name: "Source" }));
      });
      expect(screen.queryByTestId("rendered")).toBeNull();
      expect(container.textContent).toContain("# Port map");
      expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual([
         "Port",
         "port",
      ]);
   });

   it("has no switch and shows Source when the Frontend has no PanelPreview", async () => {
      const { container } = preview({ "ports.md": FILE }, false);
      expect(await screen.findByText("intro line")).toBeTruthy();
      expect(screen.queryByRole("radio")).toBeNull();
      expect(container.querySelectorAll("mark")).toHaveLength(2);
   });

   it("shows the read error for a missing file, not the rendered panel", async () => {
      preview({}, true);
      expect(await screen.findByText(/Could not read the panel/)).toBeTruthy();
      expect(screen.queryByTestId("rendered")).toBeNull();
   });
});
