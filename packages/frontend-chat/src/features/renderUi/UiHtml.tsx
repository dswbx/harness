import { HtmlFrame, type HtmlFrameProps } from "@harness/frontend-kit/htmlFrame";
import { useContext } from "react";
import { PanelContext } from "../../panels/PanelHeader";

/** render_ui `Html`: the kit's Html frame; in a panel, chat-sized text uses the UI font size. */
export function UiHtml(p: Omit<HtmlFrameProps, "inPanel">) {
   const inPanel = useContext(PanelContext) !== null;
   return <HtmlFrame {...p} inPanel={inPanel} />;
}
