import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const target = "http://127.0.0.1:7381";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 1441,
    strictPort: true,
    proxy: {
      "/ws": { target, ws: true },
      "/api": { target },
    },
  },
});
