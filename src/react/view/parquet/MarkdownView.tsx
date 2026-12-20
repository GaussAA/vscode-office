import MarkdownContent from "../shared/MarkdownContent.tsx";

/** Rendered Markdown for the parquet value panel; code fences, tables and links are live. */
export default function MarkdownView({ source }: { source: string }) {
  return (
    <MarkdownContent
      source={source}
      className="parquet-viewer__markdown"
      noteClassName="parquet-viewer__markdown-note"
      bodyClassName="parquet-viewer__markdown-body"
      fallbackClassName="parquet-viewer__inspector-body"
      imageLinkClass="parquet-viewer__markdown-image-link"
    />
  );
}
