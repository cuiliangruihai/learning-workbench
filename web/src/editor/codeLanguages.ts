import { LanguageDescription } from "@codemirror/language";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";

// Curated fenced-code languages loaded on demand without pulling in @codemirror/language-data's 100+ legacy modes.
// HTML, CSS, JS/TS, and Markdown are already bundled statically via @codemirror/lang-markdown.
export const editorialCodeLanguages: LanguageDescription[] = [
  LanguageDescription.of({
    name: "JavaScript",
    alias: ["js", "mjs", "cjs", "ecmascript", "node"],
    extensions: ["js", "mjs", "cjs"],
    support: javascript(),
  }),
  LanguageDescription.of({
    name: "JSX",
    extensions: ["jsx"],
    support: javascript({ jsx: true }),
  }),
  LanguageDescription.of({
    name: "TypeScript",
    alias: ["ts"],
    extensions: ["ts", "mts", "cts"],
    support: javascript({ typescript: true }),
  }),
  LanguageDescription.of({
    name: "TSX",
    extensions: ["tsx"],
    support: javascript({ jsx: true, typescript: true }),
  }),
  LanguageDescription.of({
    name: "Python",
    alias: ["py"],
    extensions: ["py"],
    load: () => import("@codemirror/lang-python").then((m) => m.python()),
  }),
  LanguageDescription.of({
    name: "C++",
    alias: ["c", "cpp", "cc", "cxx", "h", "hpp"],
    extensions: ["c", "cpp", "cc", "cxx", "h", "hpp"],
    load: () => import("@codemirror/lang-cpp").then((m) => m.cpp()),
  }),
  LanguageDescription.of({
    name: "Rust",
    alias: ["rs"],
    extensions: ["rs"],
    load: () => import("@codemirror/lang-rust").then((m) => m.rust()),
  }),
  LanguageDescription.of({
    name: "JSON",
    alias: ["jsonc", "json5"],
    extensions: ["json", "jsonc"],
    load: () => import("@codemirror/lang-json").then((m) => m.json()),
  }),
  LanguageDescription.of({
    name: "HTML",
    alias: ["htm", "xhtml"],
    extensions: ["html", "htm"],
    support: html(),
  }),
  LanguageDescription.of({
    name: "CSS",
    extensions: ["css"],
    support: css(),
  }),
  LanguageDescription.of({
    name: "SQL",
    alias: ["sqlite", "postgres", "postgresql", "mysql"],
    extensions: ["sql"],
    load: () => import("@codemirror/lang-sql").then((m) => m.sql()),
  }),
  LanguageDescription.of({
    name: "YAML",
    alias: ["yml"],
    extensions: ["yaml", "yml"],
    load: () => import("@codemirror/lang-yaml").then((m) => m.yaml()),
  }),
  LanguageDescription.of({
    name: "Markdown",
    alias: ["md", "mkd"],
    extensions: ["md", "markdown"],
    support: markdown(),
  }),
];
