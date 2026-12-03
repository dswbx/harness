import type { Item } from "@harness/frontend-kit/state";
import { splitRenderUi } from "./slots";

type Ui = ReturnType<typeof splitRenderUi>;
type Attached = Parameters<typeof splitRenderUi>[1];

type Edits = Parameters<typeof splitRenderUi>[2];

const uiCache = new WeakMap<readonly Item[], { attached: Attached; edits: Edits; ui: Ui }>();

/** `splitRenderUi`, shared: callers with the same `items` array, `attached` and `edits` get the same object. */
export function renderUiOf(items: Item[], attached?: Attached, edits?: Edits): Ui {
   const hit = uiCache.get(items);
   if (hit && hit.attached === attached && hit.edits === edits) return hit.ui;
   const ui = splitRenderUi(items, attached, edits);
   uiCache.set(items, { attached, edits, ui });
   return ui;
}
