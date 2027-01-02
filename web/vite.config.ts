import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { lucideDirectImports } from "../scripts/vite-lucide-direct.mjs";

export default defineConfig(({ mode }) => ({
  base: mode === "markdown" ? "./" : "/",
  plugins: [
    lucideDirectImports(),
    react(),
    {
      name: "katex-woff2-only",
      enforce: "pre",
      transform(css, id) {
        if (!id.endsWith("/katex/dist/katex.min.css")) return;
        // All supported browsers use WOFF2. Drop fallbacks before Vite emits font assets.
        return css.replace(/(format\("woff2"\)),[^;}]+/g, "$1");
      },
    },
    {
      name: "learning-workbench-api",
      async configureServer(server) {
        const { createHandler } = await import("../server/index.mjs");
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
    {
      name: "preload-primary-fonts",
      transformIndexHtml: {
        order: "post",
        handler(_html, ctx) {
          if (!ctx.bundle) return [];
          const primaryFonts =
            ctx.path === "/index.html"
              ? /^assets\/anthropic-(?:sans|mono)-digits-[\w-]+\.woff2$/
              : /^assets\/anthropic-(?:sans|mono)-300_800-normal-[\w-]+\.woff2$/;
          return Object.keys(ctx.bundle)
            .filter((file) => primaryFonts.test(file))
            .sort()
            .map((file) => ({
              tag: "link",
              attrs: {
                rel: "preload",
                href: `/${file}`,
                as: "font",
                type: "font/woff2",
                crossorigin: "",
              },
              injectTo: "head" as const,
            }));
        },
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  clearScreen: false,
  optimizeDeps: {
    exclude: ["lucide-react"],
    entries: ["index.html", "editor.html", "terminal.html"],
  },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    warmup: {
      clientFiles: ["./src/main.tsx", "./src/App.tsx", "./src/home/HomeView.tsx"],
    },
    watch: {
      ignored: ["**/dist/**", "**/coverage/**"],
    },
    fs: {
      allow: [
        import.meta.dirname,
        path.resolve(import.meta.dirname, "../node_modules"),
        path.resolve(import.meta.dirname, "../packages"),
      ],
    },
  },
  build: {
    target: ["safari17", "es2022"],
    sourcemap: false,
    rolldownOptions: {
      input: (mode === "markdown"
        ? ["editor.html"]
        : ["index.html", "editor.html", "terminal.html"]
      ).map((page) => path.resolve(import.meta.dirname, page)),
      output: {
        // Keep the runtimes cacheable across changes to UI and Markdown rules.
        codeSplitting: {
          groups: [
            { name: "katex.min", test: /[\\/]node_modules[\\/]katex[\\/]/ },
            {
              name: "react-core",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            },
            {
              name: "codemirror-core",
              test: /[\\/]node_modules[\\/]@codemirror[\\/](state|view|language|commands)[\\/]/,
            },
          ],
        },
      },
    },
  },
}));
