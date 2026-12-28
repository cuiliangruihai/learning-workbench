import { loadPanel } from "@/loadPanel";

// Dashboard panels only need Markdown and KaTeX when a document is visible.
// The session runner still imports RichText directly so questions render in one pass.
export const LazyRichText = loadPanel(() => import("./RichText").then((module) => module.RichText));
