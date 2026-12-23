import type { Handler } from "@/common/handler";
import { normalizeExternalUrl } from "@/common/externalLink";

/**
 * Bind a viewer's `openExternal` message to the host opener. The webview is untrusted, so the
 * URL is revalidated here even when the webview already ran the same check before emitting.
 */
export function bindOpenExternal(handler: Handler, openExternal: (url: string) => unknown): void {
  handler.on("openExternal", (url: unknown) => {
    const safe = normalizeExternalUrl(url);
    if (safe) void openExternal(safe);
  });
}
