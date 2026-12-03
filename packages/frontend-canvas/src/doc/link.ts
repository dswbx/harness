import type { LinkPreview } from "@harness/api";
import { newId } from "./make";
import type { LinkDisplay, LinkElement, LinkPreviewData } from "./schema";

// Link elements (ADR 0036): a web page pasted or dropped on the board, shown as a card with the
// page's preview or as a one-line chip. Pure, so it is tested alone.

/** Size of a card with a preview image, of one without, and of a chip. */
export const LINK_CARD = { w: 320, h: 280 };
export const LINK_CARD_PLAIN = { w: 320, h: 120 };
export const LINK_CHIP = { w: 300, h: 40 };

/** An http or https URL, normalized; null for anything else. */
export function webUrl(text: string): string | null {
   const t = text.trim();
   if (!/^https?:\/\/\S+$/i.test(t)) return null;
   try {
      const u = new URL(t);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
   } catch {
      return null;
   }
}

/**
 * The web URLs of dropped or pasted data: a `text/uri-list` (one per line, `#` lines are comments),
 * else plain text that is one URL alone. Text with anything else in it gives none.
 */
export function webUrls(uriList: string | undefined, plain: string | undefined): string[] {
   const fromList = (uriList ?? "")
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.startsWith("#"))
      .map(webUrl);
   if (fromList.length && fromList.every((u) => u !== null)) return fromList as string[];
   const one = plain ? webUrl(plain) : null;
   return one ? [one] : [];
}

/** The chip's text: host and path, without `www.` and a lone `/`. */
export function linkLabel(url: string): string {
   try {
      const u = new URL(url);
      const path = `${u.pathname}${u.search}`.replace(/^\/$/, "");
      return `${u.hostname.replace(/^www\./, "")}${path}`;
   } catch {
      return url;
   }
}

/** The page's host without `www.`, for the card's footer when the page names no site. */
export function linkHost(url: string): string {
   try {
      return new URL(url).hostname.replace(/^www\./, "");
   } catch {
      return url;
   }
}

/** The size for `display` and what is known of the page. */
export function linkSize(
   display: LinkDisplay,
   preview?: LinkPreviewData,
): { w: number; h: number } {
   if (display === "link") return LINK_CHIP;
   if (!preview) return LINK_CARD;
   return preview.error || !(preview.imagePath || preview.image) ? LINK_CARD_PLAIN : LINK_CARD;
}

/** A new link element centered on `at`, made by the user; its preview is read after. */
export function makeLink(
   url: string,
   at: { x: number; y: number },
   display: LinkDisplay = "card",
): LinkElement {
   const { w, h } = linkSize(display);
   return {
      id: newId("link"),
      type: "link",
      x: Math.round(at.x - w / 2),
      y: Math.round(at.y - h / 2),
      w,
      h,
      style: {},
      createdAt: Date.now(),
      createdBy: "user",
      url,
      display,
   };
}

/** The element's `preview` from the core's answer: only fields with a value. */
export function previewOf(p: LinkPreview, now: number): LinkPreviewData {
   const out: LinkPreviewData = { fetchedAt: now };
   if (p.title) out.title = p.title;
   if (p.description) out.description = p.description;
   if (p.site_name) out.siteName = p.site_name;
   if (p.image) out.image = p.image;
   if (p.image_file) out.imagePath = p.image_file.path;
   if (p.favicon) out.favicon = p.favicon;
   return out;
}

/** The element's `preview` when the page could not be read. */
export const failedPreview = (error: string, now: number): LinkPreviewData => ({
   error,
   fetchedAt: now,
});

/** Whether the card shows as a chip: a chip by choice, or a page that could not be read. */
export const showsAsChip = (el: LinkElement) => el.display === "link" || !!el.preview?.error;
