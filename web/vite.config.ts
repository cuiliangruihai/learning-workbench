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
        const handle = await createHandler({
          enableOtd: process.env.WORKBENCH_OTD_DISABLED !== "1",
        });
        server.middlewares.use((req, res, next) => {
          if (req.url?.startsWith("/api/") || req.url?.startsWith("/vault-assets/"))
            return handle(req, res);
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
    fs: {
      allow: [
        __dirname,
        path.resolve(__dirname, "../node_modules"),
        path.resolve(__dirname, "../packages"),
      ],
    },
  },
  build: {
    target: ["safari17", "es2022"],
    sourcemap: false,
    rollupOptions: {
      output: {
        // Keep the runtimes cacheable across changes to UI and Markdown rules.
        manualChunks: {
          "react-core": ["react", "react/jsx-runtime", "react-dom/client"],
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
