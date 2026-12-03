// Run 1 used `undefined` (tldraw default: cdn.tldraw.com). Runs 2+ self-host via @tldraw/assets.
import { getAssetUrlsByImport } from "@tldraw/assets/imports.vite";

export const assetUrls = getAssetUrlsByImport();
