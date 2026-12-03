// Similar shims to tldraw's own TestEditor (happy-dom already has navigator.clipboard).
// @ts-expect-error not in happy-dom
window.ClipboardItem ??= class {}
