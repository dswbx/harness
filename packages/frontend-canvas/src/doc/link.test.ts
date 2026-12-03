import { describe, expect, it } from "vitest";
import {
   failedPreview,
   LINK_CARD,
   LINK_CARD_PLAIN,
   LINK_CHIP,
   linkLabel,
   linkSize,
   makeLink,
   previewOf,
   webUrl,
   webUrls,
} from "./link";
import { elementError } from "./parse";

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
   });
});
