import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

import { createHandler } from "../server/index.mjs";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "learning-workbench-api",
      async configureServer(server) {
        const handle = await createHandler();
        server.middlewares.use((req, res, next) => {
          if (req.url?.startsWith("/api/")) return handle(req, res);
          next();
        });
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    fs: { allow: [__dirname, path.resolve(__dirname, "../node_modules")] },
  },
  build: {
    target: ["safari17", "es2022"],
    sourcemap: false,
    rollupOptions: {
      output: {
        // Keep the editor runtime cacheable across changes to note UI and Markdown rules.
        manualChunks: {
          "codemirror-core": [
            "@codemirror/state",
            "@codemirror/view",
            "@codemirror/language",
            "@codemirror/commands",
          ],
        },
      },
    },
  },
});
