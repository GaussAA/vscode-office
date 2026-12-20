import { useCallback, useEffect, useRef, useState } from "react";
import { $t } from "../../i18n/i18nConfig.ts";
import { embeddedMediaBytes, type EmbeddedMediaInfo } from "../../../common/embeddedImage.ts";
import { MAX_MEDIA_SAVE_BYTES, type MediaSaveResult } from "../../../common/mediaSaveTypes.ts";
import { sendMediaSave } from "../../util/mediaSave.ts";
import { handler } from "../../util/vscode.ts";
import type { JsonlSelection } from "./entrySelection.ts";

interface UseEntryMediaSaveOptions {
  selection: JsonlSelection | null;
  media: EmbeddedMediaInfo | null;
  index: number;
}

/**
 * Owns the inline-media Save As action, its host result listener and the transient notice.
 * EntryDetail only decides when a media selection opens the panel and renders the notice.
 */
export function useEntryMediaSave({ selection, media, index }: UseEntryMediaSaveOptions) {
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const saveTimer = useRef(0);

  useEffect(
    () => () => {
      window.clearTimeout(saveTimer.current);
    },
    [],
  );

  const showSaveNotice = useCallback((text: string) => {
    setSaveNotice(text);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => setSaveNotice(null), 4000);
  }, []);

  const resetSaveNotice = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    setSaveNotice(null);
  }, []);

  const saveMedia = useCallback(async () => {
    if (!selection || typeof selection.value !== "string" || !media) return;
    const image = media.kind === "image";
    if (media.bytes > MAX_MEDIA_SAVE_BYTES) {
      showSaveNotice(
        $t(image ? "jsonl.imageTooLarge" : "parquet.mediaTooLarge", {
          max: String(MAX_MEDIA_SAVE_BYTES / 1024 / 1024),
        }),
      );
      return;
    }
    const bytes = embeddedMediaBytes(selection.value);
    if (!bytes) {
      showSaveNotice(
        $t(image ? "jsonl.imageSaveFailed" : "parquet.mediaSaveFailed", {
          error: image ? "Invalid image data" : "Invalid media data",
        }),
      );
      return;
    }
    try {
      const result = await sendMediaSave(
        handler,
        bytes,
        `${image ? "image" : "media"}-${index + 1}.${media.extension}`,
      );
      if (result === "too-large") {
        showSaveNotice(
          $t(image ? "jsonl.imageTooLarge" : "parquet.mediaTooLarge", {
            max: String(MAX_MEDIA_SAVE_BYTES / 1024 / 1024),
          }),
        );
      }
    } catch (cause) {
      showSaveNotice(
        $t(image ? "jsonl.imageSaveFailed" : "parquet.mediaSaveFailed", {
          error: cause instanceof Error ? cause.message : String(cause),
        }),
      );
    }
  }, [selection, media, index, showSaveNotice]);

  useEffect(() => {
    handler.on("mediaSaveResult", (payload: MediaSaveResult | undefined) => {
      if (!payload || payload.cancelled) return;
      const image = media?.kind === "image";
      if (payload.saved) {
        showSaveNotice(
          $t(image ? "jsonl.imageSaved" : "parquet.mediaSaved", { path: payload.path ?? "" }),
        );
      } else {
        showSaveNotice(
          $t(image ? "jsonl.imageSaveFailed" : "parquet.mediaSaveFailed", {
            error: payload.error ?? "Unknown error",
          }),
        );
      }
    });
  }, [media?.kind, showSaveNotice]);

  return { saveNotice, saveMedia, resetSaveNotice };
}
