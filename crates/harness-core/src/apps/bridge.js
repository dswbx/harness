// Added by the Harness proxy to an App's HTML pages (ADR 0033). It sends the page's console
// lines and errors to the App's log, and tells the panel which page shows.
(() => {
   if (window.__harnessBridge) return;
   window.__harnessBridge = true;
   const queue = [];
   let timer = 0;
   const flush = () => {
      timer = 0;
      if (!queue.length) return;
      const body = JSON.stringify(queue.splice(0));
      fetch("/__harness/console", {
         method: "POST",
         body,
         keepalive: true,
         headers: { "content-type": "application/json" },
      }).catch(() => {});
   };
   const text = (a) => {
      try {
         if (a instanceof Error) return a.stack || String(a);
         if (a && typeof a === "object") return JSON.stringify(a);
      } catch {}
      return String(a);
   };
   const push = (level, args) => {
      queue.push({ level, text: Array.from(args, text).join(" ").slice(0, 4000) });
      if (queue.length > 200) queue.splice(0, queue.length - 200);
      if (!timer) timer = setTimeout(flush, 250);
   };
   for (const level of ["error", "warn", "info", "log"]) {
      const original = console[level];
      console[level] = function (...args) {
         push(level, args);
         return original.apply(this, args);
      };
   }
   addEventListener("error", (e) => push("error", [e.error || e.message]));
   addEventListener("unhandledrejection", (e) => push("error", ["Unhandled rejection:", e.reason]));
   addEventListener("pagehide", flush);
   const where = () => {
      if (parent === window) return;
      try {
         parent.postMessage(
            { harness: "app", type: "location", href: location.href, title: document.title },
            "*",
         );
      } catch {}
   };
   for (const k of ["pushState", "replaceState"]) {
      const original = history[k];
      history[k] = function (...args) {
         const r = original.apply(this, args);
         where();
         return r;
      };
   }
   addEventListener("popstate", where);
   addEventListener("hashchange", where);
   addEventListener("load", where);
   if (document.readyState === "loading") addEventListener("DOMContentLoaded", where);
   else where();
})();
