import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";

afterEach(cleanup);

const doc = "---\nname: demo\ntags: [a, b]\ndraft: false\n---\n\n# Title\n\nBody text.";

describe("Markdown frontmatter", () => {
   it("shows a closed row of keys instead of a rule and a heading", () => {
      const { container, getByRole } = render(<Markdown>{doc}</Markdown>);
      expect(container.querySelector("hr")).toBeNull();
      expect(container.querySelectorAll("h1, h2")).toHaveLength(1);
      expect(container.querySelector("h1")?.textContent).toBe("Title");
      const toggle = getByRole("button", { name: /Frontmatter/ });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.textContent).toContain("name: demo");
      expect(toggle.textContent).toContain("tags: a, b");
   });

   it("opens to a table of every key", () => {
      const { container, getByRole } = render(<Markdown>{doc}</Markdown>);
      fireEvent.click(getByRole("button", { name: /Frontmatter/ }));
      const keys = [...container.querySelectorAll("dt")].map((d) => d.textContent);
      expect(keys).toEqual(["name", "tags", "draft"]);
      expect([...container.querySelectorAll("dd")].map((d) => d.textContent)).toEqual([
         "demo",
         "ab",
         "false",
      ]);
   });

   it("keeps a leading rule that is not frontmatter", () => {
      const { container, queryByRole } = render(<Markdown>{"---\n\nJust text."}</Markdown>);
      expect(container.querySelector("hr")).not.toBeNull();
      expect(queryByRole("button", { name: /Frontmatter/ })).toBeNull();
   });
});
