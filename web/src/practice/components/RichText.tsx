import React, { useMemo } from "react";
import { renderMarkdown } from "../markdown";

interface RichTextProps {
  text: string;
  className?: string;
  inline?: boolean;
  plainLinks?: boolean;
  onWikiClick?: (title: string) => void;
}

export const RichText: React.FC<RichTextProps> = React.memo(function RichText({
  text,
  className = "",
  inline = false,
  plainLinks = false,
  onWikiClick,
}) {
  const html = useMemo(() => {
    const renderedRaw = renderMarkdown(text);
    const rendered = plainLinks
      ? renderedRaw.replace(
          /<button\b[^>]*data-wiki-link="[^"]*"[^>]*>([\s\S]*?)<\/button>/g,
          '<span class="pw-sheet-wiki">$1</span>',
        )
      : renderedRaw;
    if (!inline) return rendered;
    const trimmed = rendered.trim();
    // Strip a single wrapping <p>...</p> so inline RichText flows inside sentences & labels
    if (trimmed.startsWith("<p>") && trimmed.endsWith("</p>")) {
      const inner = trimmed.slice(3, -4);
      if (!inner.includes("<p>")) return inner;
    }
    return trimmed;
  }, [text, inline, plainLinks]);

  const handleClick = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest<HTMLButtonElement>("[data-wiki-link]");
    if (btn && onWikiClick) {
      e.preventDefault();
      const title = btn.dataset.wikiLink;
      if (title) onWikiClick(title);
    }
  };

  if (inline) {
    return (
      <span
        className={`pw-rich pw-rich-inline ${className}`}
        onClick={handleClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  return (
    <div
      className={`pw-rich ${className}`}
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
