import { describe, expect, it } from "vitest";
import { findUrls, shortHost, shortUrl } from "./links";

describe("shortUrl", () => {
   it("drops the scheme, www., fragment and a lone slash; keeps path and query", () => {
      expect(shortUrl("https://www.example.com/docs/a?b=1#c")).toBe("example.com/docs/a?b=1");
      expect(shortUrl("http://example.com/")).toBe("example.com");
      expect(shortUrl("https://example.com")).toBe("example.com");
      expect(shortUrl("https://example.com:8080/x/")).toBe("example.com:8080/x/");
      expect(shortUrl("https://example.com/a%20b")).toBe("example.com/a b");
      expect(shortUrl("https://www.bücher.example/straße?q=ä#x")).toBe("bücher.example/straße?q=ä");
      expect(shortUrl("https://user@Bücher.example:8080/")).toBe("bücher.example:8080");
      expect(shortUrl("https://xn--bcher-kva.example/a")).toBe("xn--bcher-kva.example/a");
      expect(shortHost("https://www.bücher.example/straße")).toBe("bücher.example");
      expect(shortHost("https://example.com:8080/x")).toBe("example.com:8080");
   });
   it("falls back to the text for a URL it can't parse", () => {
      expect(shortUrl("https://exa mple.com/x#y")).toBe("exa mple.com/x");
   });
});

describe("findUrls", () => {
   const urls = (t: string) => findUrls(t).map((m) => m.url);
   it("finds bare URLs, without trailing punctuation", () => {
      expect(urls("see https://example.com/a. and (http://x.dev/b?c=1), ok")).toEqual([
         "https://example.com/a",
         "http://x.dev/b?c=1",
      ]);
      expect(findUrls("x https://e.dev/a_b y")[0]).toEqual({
         start: 2,
         end: 19,
         url: "https://e.dev/a_b",
      });
   });
   it("needs a boundary before and something after the scheme", () => {
      expect(urls('xhttps://example.com https:// <https://a.dev> "https://b.dev"')).toEqual([]);
   });
});
