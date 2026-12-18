import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo, type MouseEvent } from "react";
import { normalizeExternalUrl } from "@/common/externalLink";
import { $t } from "../../i18n/i18nConfig.ts";
import { handler } from "../../util/vscode.ts";
import { leadingFrontmatterLength } from "./parquetMarkdownDetect.ts";

/** Rendering budget: past this, huge READMEs stay usable in the value panel. */
export const MARKDOWN_PREVIEW_LIMIT = 100_000;

/** Raw HTML in a README is untrusted; only presentational Markdown HTML survives. */
const FORBID_TAGS = [
  "script",
  "style",
  "iframe",
  "frame",
  "object",
  "embed",
  "form",
  "button",
  "textarea",
  "select",
  "option",
  "link",
  "meta",
  "base",
  "video",
  "audio",
  "source",
  "track",
  "canvas",
  "dialog",
];
const FORBID_ATTR = ["style", "srcset", "formaction", "ping"];

interface RenderedMarkdown {
  html: string;
  truncated: boolean;
}

function safeImageSource(source: string): boolean {
  return /^(?:data:image\/(?:png|jpe?g|gif|webp|bmp);|blob:)/i.test(source);
}

/**
 * Convert Markdown source to sanitized HTML. Links are restricted to the same http(s) rule as
 * grid links; remote images become clickable alt-text links instead of issuing network requests
 * under the strict webview CSP. Inline data/blob images are allowed and lazy-loaded.
 */
export function renderMarkdownHtml(source: string): RenderedMarkdown | null {
  const frontmatter = leadingFrontmatterLength(source);
  let body = source.slice(frontmatter).trimStart();
  if (!body) {
    // Front matter only: keep the text visible instead of rendering an empty preview.
    body = source.slice(0, MARKDOWN_PREVIEW_LIMIT);
  }
  const truncated = body.length > MARKDOWN_PREVIEW_LIMIT;
  let clipped = body;
  if (truncated) {
    let prefix = body.slice(0, MARKDOWN_PREVIEW_LIMIT);
    const lineBreak = prefix.lastIndexOf("\n");
    if (lineBreak > MARKDOWN_PREVIEW_LIMIT / 2) prefix = prefix.slice(0, lineBreak);
    clipped = `${prefix}\n\n…`;
  }

  let parsed: string | Promise<string>;
  try {
    parsed = marked.parse(clipped, { gfm: true, breaks: false, async: false }) as
      | string
      | Promise<string>;
  } catch {
    return null;
  }
  if (typeof parsed !== "string") return null;

  let clean: string;
  try {
    clean = String(
      DOMPurify.sanitize(parsed, {
        USE_PROFILES: { html: true },
        FORBID_TAGS,
        FORBID_ATTR,
      }),
    );
  } catch {
    return null;
  }

  const template = document.createElement("template");
  template.innerHTML = clean;
  const root = template.content;

  for (const anchor of Array.from(root.querySelectorAll("a"))) {
    const url = normalizeExternalUrl(anchor.getAttribute("href") ?? "");
    if (url) {
      anchor.setAttribute("href", url);
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    } else {
      // Anchors and unsafe schemes stay as inert text; the click handler also refuses them.
      anchor.removeAttribute("href");
      anchor.removeAttribute("target");
      anchor.removeAttribute("rel");
    }
  }

  for (const image of Array.from(root.querySelectorAll("img"))) {
    const source = image.getAttribute("src") ?? "";
    if (safeImageSource(source)) {
      image.setAttribute("loading", "lazy");
      image.setAttribute("decoding", "async");
      continue;
    }
    const alt = image.getAttribute("alt")?.trim() || source || "image";
    const url = normalizeExternalUrl(source);
    const replacement = document.createElement(url ? "a" : "span");
    replacement.className = "parquet-viewer__markdown-image-link";
    replacement.textContent = `[Image: ${alt}]`;
    if (url && replacement instanceof HTMLAnchorElement) {
      replacement.setAttribute("href", url);
      replacement.setAttribute("target", "_blank");
      replacement.setAttribute("rel", "noopener noreferrer");
    }
    image.replaceWith(replacement);
  }

  return { html: template.innerHTML, truncated };
}

/** Rendered Markdown for the parquet value panel; code fences, tables and links are live. */
export default function MarkdownView({ source }: { source: string }) {
  const rendered = useMemo(() => renderMarkdownHtml(source), [source]);

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target.closest("a") : null;
    if (!target || !event.currentTarget.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    const url = normalizeExternalUrl(target.getAttribute("href") ?? "");
    if (url) handler.emit("openExternal", url);
  };

  if (!rendered) {
    return (
      <pre className="parquet-viewer__inspector-body">
        {source.slice(0, MARKDOWN_PREVIEW_LIMIT)}
      </pre>
    );
  }

  return (
    <div className="parquet-viewer__markdown" onClick={handleClick}>
      {rendered.truncated && (
        <p className="parquet-viewer__markdown-note">
          {$t("parquet.markdownTruncated", { max: MARKDOWN_PREVIEW_LIMIT.toLocaleString() })}
        </p>
      )}
      <div
        className="parquet-viewer__markdown-body"
        dangerouslySetInnerHTML={{ __html: rendered.html }}
      />
    </div>
  );
}
