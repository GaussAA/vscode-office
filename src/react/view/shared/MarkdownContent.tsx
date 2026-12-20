import { useMemo, type MouseEvent } from "react";
import { normalizeExternalUrl } from "@/common/externalLink";
import { $t } from "../../i18n/i18nConfig.ts";
import { handler } from "../../util/vscode.ts";
import { MARKDOWN_PREVIEW_LIMIT, renderMarkdownHtml } from "../../util/markdown.ts";

interface MarkdownContentProps {
  source: string;
  className: string;
  noteClassName: string;
  bodyClassName: string;
  fallbackClassName: string;
  imageLinkClass: string;
}

/**
 * Shared sanitized Markdown body for both value panels. The callers own only their theme
 * classes; link routing, CSP-safe images and the rendering budget stay in one place.
 */
export default function MarkdownContent({
  source,
  className,
  noteClassName,
  bodyClassName,
  fallbackClassName,
  imageLinkClass,
}: MarkdownContentProps) {
  const rendered = useMemo(
    () => renderMarkdownHtml(source, { imageLinkClass }),
    [source, imageLinkClass],
  );

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target.closest("a") : null;
    if (!target || !event.currentTarget.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    const url = normalizeExternalUrl(target.getAttribute("href") ?? "");
    if (url) handler.emit("openExternal", url);
  };

  if (!rendered) {
    return <pre className={fallbackClassName}>{source.slice(0, MARKDOWN_PREVIEW_LIMIT)}</pre>;
  }

  return (
    <div className={className} onClick={handleClick}>
      {rendered.truncated && (
        <p className={noteClassName}>
          {$t("common.markdownTruncated", { max: MARKDOWN_PREVIEW_LIMIT.toLocaleString() })}
        </p>
      )}
      <div className={bodyClassName} dangerouslySetInnerHTML={{ __html: rendered.html }} />
    </div>
  );
}
