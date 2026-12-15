import { type LinkPreview, shortHost, shortUrl } from "@harness/api";
import { newId } from "./make";
import type { Op } from "./ops";
import {
   LINK_ICON_FAVICON,
   LINK_ICON_NONE,
   type LinkDisplay,
   type LinkElement,
   type LinkPreviewData,
} from "./schema";

// Link elements (ADR 0036): a web page pasted or dropped on the board, shown as a card with the
// page's preview or as a one-line chip. Pure, so it is tested alone.

/** Size of a card with a preview image, of one without, and of a chip. */
export const LINK_CARD = { w: 320, h: 280 };
export const LINK_CARD_PLAIN = { w: 320, h: 120 };
/**
 * A Linear issue card (ADR 0045) as pasted: header, a 1-line title and one row of chips, wide so
 * the chips fit on one line. The description and the URL footer show when the user makes it taller.
 */
export const LINK_CARD_ISSUE = { w: 404, h: 87 };
/** Earlier default sizes of an issue card, shrunk once to `LINK_CARD_ISSUE` while unchanged. */
export const LINK_CARD_ISSUE_OLD = [
   { w: 360, h: 200 },
   { w: 440, h: 96 },
] as const;
/** A GitHub PR card as pasted: header, a 2-line title, one meta row and the URL footer. */
export const LINK_CARD_PR = { w: 300, h: 136 };
export const LINK_CHIP = { w: 300, h: 40 };

/**
 * A link shown from its service, not from its page: `issue` a Linear issue (Linear connected), `pr` a GitHub PR
 * (`gh` signed in). Null: a page.
 */
export type LiveLink = "issue" | "pr";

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

/** The chip's text: host and path, without `www.` and a lone `/` (`shortUrl`). */
export const linkLabel = shortUrl;

/** The page's host without `www.`, for the card's footer when the page names no site. */
export const linkHost = shortHost;

/**
 * The size for `display` and what is known of the page. `live`: the link is a Linear issue or a PR shown from its
 * service (the card is the issue or the PR, not a page preview).
 */
export function linkSize(
   display: LinkDisplay,
   preview?: LinkPreviewData,
   live: LiveLink | null = null,
): { w: number; h: number } {
   if (display === "link") return LINK_CHIP;
   if (live === "issue") return LINK_CARD_ISSUE;
   if (live === "pr") return LINK_CARD_PR;
   if (!preview) return LINK_CARD;
   return preview.error || !(preview.imagePath || preview.image) ? LINK_CARD_PLAIN : LINK_CARD;
}

/** A new link element centered on `at`, made by the user (or `createdBy`); its preview is read after. */
export function makeLink(
   url: string,
   at: { x: number; y: number },
   display: LinkDisplay = "card",
   createdBy = "user",
   live: LiveLink | null = null,
): LinkElement {
   const { w, h } = linkSize(display, undefined, live);
   return {
      id: newId("link"),
      type: "link",
      x: Math.round(at.x - w / 2),
      y: Math.round(at.y - h / 2),
      w,
      h,
      style: {},
      createdAt: Date.now(),
      createdBy,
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

/** The chip's text: its `label`, else the short URL. */
export const chipText = (el: LinkElement): string => el.label?.trim() || linkLabel(el.url);

/** What the chip draws before its text. */
export type ChipIcon =
   | { kind: "favicon"; src: string }
   | { kind: "lucide"; name: string }
   | { kind: "link" }
   | { kind: "none" };

/**
 * The chip's icon. `favicon`: web icons may show (not in `canvas_view`). `isIcon`: whether a name is
 * a Lucide icon (null while the library loads: the name is drawn when it loads). Auto (no `icon`), a
 * name Lucide does not have, and `favicon`: the page's icon, else the link icon.
 */
export function chipIcon(
   el: LinkElement,
   favicon: boolean,
   isIcon: (name: string) => boolean | null,
): ChipIcon {
   const icon = el.icon;
   if (icon === LINK_ICON_NONE) return { kind: "none" };
   if (icon && icon !== LINK_ICON_FAVICON && isIcon(icon) !== false)
      return { kind: "lucide", name: icon };
   const src = favicon ? el.preview?.favicon : undefined;
   return src ? { kind: "favicon", src } : { kind: "link" };
}

/** Which choice of the icon menu the chip has: the page's icon (also auto), a Lucide icon, or none. */
export function iconChoice(el: LinkElement): "site" | "icon" | "none" {
   if (el.icon === LINK_ICON_NONE) return "none";
   return el.icon && el.icon !== LINK_ICON_FAVICON ? "icon" : "site";
}

/**
 * The op that sets the chip's text (trimmed): empty or blank text removes `label` (the short URL
 * shows), and so does the short URL itself. Null: no change.
 */
export function labelOp(el: LinkElement, text: string): Op | null {
   const t = text.trim();
   if (!t || t === linkLabel(el.url))
      return el.label === undefined
         ? null
         : { op: "update", id: el.id, patch: {}, unset: ["label"] };
   return t === el.label ? null : { op: "update", id: el.id, patch: { label: t } };
}

/**
 * The op that points link `el` at the page `text` (must pass `webUrl`): the old preview goes (the new
 * page is read after), `label` and `icon` stay unless `freshText` (the text comes from the new page).
 * "invalid": not a web URL. Null: nothing changes.
 */
export function urlOp(el: LinkElement, text: string, freshText: boolean): Op | "invalid" | null {
   const url = webUrl(text);
   if (!url) return "invalid";
   const dropLabel = freshText && el.label !== undefined;
   if (url === el.url && !dropLabel) return null;
   const unset = [
      ...(url !== el.url && el.preview ? ["preview"] : []),
      ...(dropLabel ? ["label"] : []),
   ];
   return {
      op: "update",
      id: el.id,
      // A new page may resize a card at its default size (no undo step): the size goes in the
      // patch, so undo puts it back with the old preview.
      patch: url === el.url ? {} : { url, w: el.w, h: el.h },
      ...(unset.length ? { unset } : {}),
   };
}

/** A link's name (selection, search): a chip's own text, else the page's title, else the short URL. */
export const linkName = (el: LinkElement): string =>
   (showsAsChip(el) && el.label?.trim()) || el.preview?.title || linkLabel(el.url);
