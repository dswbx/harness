import { describe, expect, it } from "vitest";
import {
   chipIcon,
   chipText,
   failedPreview,
   iconChoice,
   LINK_CARD,
   LINK_CARD_ISSUE,
   LINK_CARD_PLAIN,
   LINK_CARD_PR,
   LINK_CHIP,
   labelOp,
   linkLabel,
   linkSize,
   makeLink,
   previewOf,
   urlOp,
   webUrl,
   webUrls,
} from "./link";
import { elementError } from "./parse";
import type { LinkElement } from "./schema";

describe("webUrl and webUrls", () => {
   it.each([
      ["https://example.test/a?b=1#c", "https://example.test/a?b=1#c"],
      ["  http://example.test  ", "http://example.test/"],
      ["HTTPS://Example.test/X", "https://example.test/X"],
   ])("%s is a web URL", (text, url) => expect(webUrl(text)).toBe(url));

   it.each([
      "example.test",
      "ftp://example.test/file",
      "javascript:alert(1)",
      "see https://example.test",
      "https://example.test and more",
      "https://a.test\nhttps://b.test",
      "",
   ])("%j is not one", (text) => expect(webUrl(text)).toBeNull());

   it("takes every URL of a uri-list, else plain text that is one URL alone", () => {
      expect(webUrls("# from a browser\r\nhttps://a.test/1\r\nhttps://b.test/2", "x")).toEqual([
         "https://a.test/1",
         "https://b.test/2",
      ]);
      expect(webUrls("", "https://a.test/")).toEqual(["https://a.test/"]);
      expect(webUrls("not a url", "https://a.test/")).toEqual(["https://a.test/"]);
      expect(webUrls(undefined, "two words")).toEqual([]);
   });
});

describe("link elements", () => {
   it("labels a link by host and path", () => {
      expect(linkLabel("https://www.example.test/")).toBe("example.test");
      expect(linkLabel("https://example.test/a/b?c=1")).toBe("example.test/a/b?c=1");
      expect(linkLabel("https://www.bücher.example/a")).toBe("bücher.example/a");
   });

   it("a new link is a valid card centered on the point", () => {
      const el = makeLink("https://example.test/", { x: 100, y: 100 });
      expect(elementError(el)).toBeNull();
      expect(el).toMatchObject({ type: "link", display: "card", ...LINK_CARD });
      expect(el.x + el.w / 2).toBe(100);
   });

   it("keeps the preview fields that have a value, and the stored image's path", () => {
      const p = previewOf(
         {
            url: "https://example.test/",
            title: "Made-up page",
            description: null,
            site_name: "Example",
            image: "https://example.test/i.png",
            favicon: null,
            image_file: {
               path: "canvas/files/i.png",
               name: "i.png",
               size: 4,
               mime: "image/png",
               natural_w: 2,
               natural_h: 1,
            },
         },
         5,
      );
      expect(p).toEqual({
         title: "Made-up page",
         siteName: "Example",
         image: "https://example.test/i.png",
         imagePath: "canvas/files/i.png",
         fetchedAt: 5,
      });
      expect(
         elementError({ ...makeLink("https://example.test/", { x: 0, y: 0 }), preview: p }),
      ).toBeNull();
   });

   it("sizes a card by what the page has, a chip alike", () => {
      expect(linkSize("card")).toEqual(LINK_CARD);
      expect(linkSize("card", { fetchedAt: 1, image: "https://example.test/i.png" })).toEqual(
         LINK_CARD,
      );
      expect(linkSize("card", { fetchedAt: 1, title: "t" })).toEqual(LINK_CARD_PLAIN);
      expect(linkSize("card", failedPreview("HTTP 404", 1))).toEqual(LINK_CARD_PLAIN);
      expect(linkSize("link", { fetchedAt: 1, image: "x" })).toEqual(LINK_CHIP);
      expect(linkSize("card", undefined, "issue")).toEqual(LINK_CARD_ISSUE);
      expect(linkSize("card", undefined, "pr")).toEqual(LINK_CARD_PR);
      expect(linkSize("link", undefined, "issue")).toEqual(LINK_CHIP);
      expect(linkSize("link", undefined, "pr")).toEqual(LINK_CHIP);
   });
});

describe("a chip's text and icon", () => {
   const chip = (extra: Partial<LinkElement> = {}): LinkElement => ({
      ...makeLink("https://example.test/recipes/soup", { x: 0, y: 0 }, "link"),
      id: "link1",
      ...extra,
   });
   const lucide = (n: string) => n === "carrot";

   it("shows its label, else the short URL", () => {
      expect(chipText(chip())).toBe("example.test/recipes/soup");
      expect(chipText(chip({ label: "Soup" }))).toBe("Soup");
      expect(chipText(chip({ label: "  " }))).toBe("example.test/recipes/soup");
   });

   it("auto icon: the page's icon when it has one, else the link icon", () => {
      expect(chipIcon(chip(), true, lucide)).toEqual({ kind: "link" });
      const withIcon = chip({ preview: { favicon: "https://example.test/f.ico", fetchedAt: 1 } });
      expect(chipIcon(withIcon, true, lucide)).toEqual({
         kind: "favicon",
         src: "https://example.test/f.ico",
      });
      // canvas_view draws no web images.
      expect(chipIcon(withIcon, false, lucide)).toEqual({ kind: "link" });
      expect(chipIcon({ ...withIcon, icon: "favicon" }, true, lucide).kind).toBe("favicon");
      expect(iconChoice(withIcon)).toBe("site");
   });

   it("a Lucide name, none, and a name Lucide does not have (auto)", () => {
      expect(chipIcon(chip({ icon: "carrot" }), true, lucide)).toEqual({
         kind: "lucide",
         name: "carrot",
      });
      expect(chipIcon(chip({ icon: "none" }), true, lucide)).toEqual({ kind: "none" });
      expect(chipIcon(chip({ icon: "no-such-icon" }), true, lucide)).toEqual({ kind: "link" });
      // While the library loads the name is kept: it shows once loaded.
      expect(chipIcon(chip({ icon: "carrot" }), true, () => null).kind).toBe("lucide");
      expect(iconChoice(chip({ icon: "carrot" }))).toBe("icon");
      expect(iconChoice(chip({ icon: "none" }))).toBe("none");
   });

   it("saving empty, blank or the short URL as text removes the label", () => {
      const el = chip({ label: "Soup" });
      expect(labelOp(el, "")).toEqual({ op: "update", id: "link1", patch: {}, unset: ["label"] });
      expect(labelOp(el, "   ")).toEqual({
         op: "update",
         id: "link1",
         patch: {},
         unset: ["label"],
      });
      expect(labelOp(el, "example.test/recipes/soup")?.op).toBe("update");
      expect(labelOp(chip(), "")).toBeNull();
      expect(labelOp(chip(), "example.test/recipes/soup")).toBeNull();
      expect(labelOp(el, " Soup ")).toBeNull();
      expect(labelOp(el, " Soup for winter ")).toEqual({
         op: "update",
         id: "link1",
         patch: { label: "Soup for winter" },
      });
   });

   it("a new URL drops the old preview and keeps label and icon, unless the text comes from the new page", () => {
      const el = chip({ label: "Soup", icon: "carrot", preview: { title: "Soup", fetchedAt: 1 } });
      expect(urlOp(el, "ftp://example.test/", false)).toBe("invalid");
      expect(urlOp(el, "example.test/bread", false)).toBe("invalid");
      expect(urlOp(el, " https://example.test/recipes/soup ", false)).toBeNull();
      expect(urlOp(el, "https://example.test/bread", false)).toEqual({
         op: "update",
         id: "link1",
         patch: { url: "https://example.test/bread", w: el.w, h: el.h },
         unset: ["preview"],
      });
      expect(urlOp(el, "https://example.test/bread", true)).toEqual({
         op: "update",
         id: "link1",
         patch: { url: "https://example.test/bread", w: el.w, h: el.h },
         unset: ["preview", "label"],
      });
      // The same page with fresh text: only the label goes.
      expect(urlOp(el, "https://example.test/recipes/soup", true)).toEqual({
         op: "update",
         id: "link1",
         patch: {},
         unset: ["label"],
      });
   });
});
