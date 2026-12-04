// The kit's Html frame API: `@harness/frontend-kit/htmlFrame` (ADR 0013, ADR 0033). Kit files import each other by relative path, never by package name.
export { FillFrame, HtmlFrame, type HtmlFrameProps, NoOpenFrame } from "./HtmlFrame";
export { buildSrcdoc, HTML_CSP, themeCss } from "./htmlBridge";
