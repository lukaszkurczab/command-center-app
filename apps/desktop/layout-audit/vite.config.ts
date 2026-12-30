import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** Serves the real UI with a fake Tauri host, so the layout can be measured without the app (see scripts/layout-audit.ts). `--mode demo` answers with the made-up projects instead of the layout stress data. */
export default defineConfig(({ mode }) => ({
  root: here(".."),
  plugins: [react()],
  resolve: {
    alias: [
      { find: "@tauri-apps/api/core", replacement: here(mode === "demo" ? "./demo-core.ts" : "./mock-core.ts") },
      { find: "@tauri-apps/api/event", replacement: here("./mock-event.ts") },
      { find: "@tauri-apps/plugin-dialog", replacement: here("./mock-dialog.ts") },
    ],
  },
  server: { port: Number(process.env["CC_AUDIT_PORT"] ?? 5190), strictPort: true, host: "127.0.0.1" },
}));
