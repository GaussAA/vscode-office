import * as vscode from "vscode";
import { extname } from "node:path";
import type { Handler } from "@/common/handler";
import type { MediaSaveChunk, MediaSaveRequest, MediaSaveResult } from "@/common/mediaSaveTypes";
import {
  MediaSaveAssembler,
  sanitizeMediaFileName,
  type CompletedMediaSave,
} from "@/service/mediaSave";

/**
 * Host side of the shared media Save As protocol. Parquet raw media and JSONL/JSON inline
 * images use the same chunked transport and dialog path, so the validation and memory bounds
 * live in one place instead of being copied per viewer.
 */
export class MediaSaveHost {
  private readonly assemblers = new WeakMap<Handler, MediaSaveAssembler>();

  private assembler(handler: Handler): MediaSaveAssembler {
    let assembler = this.assemblers.get(handler);
    if (!assembler) {
      assembler = new MediaSaveAssembler();
      this.assemblers.set(handler, assembler);
    }
    return assembler;
  }

  private reply(
    handler: Handler,
    requestId: number,
    result: Omit<MediaSaveResult, "requestId">,
  ): void {
    handler.emit("mediaSaveResult", {
      requestId,
      ...result,
    } satisfies MediaSaveResult);
  }

  /**
   * Start a chunked Save As. The webview supplies only a suggested basename, byte length, and
   * chunk count; the host validates the plan and assembles the chunks before opening the save
   * dialog, so a crafted message cannot name a directory or bypass the size limit.
   */
  begin(request: Partial<MediaSaveRequest> | undefined, handler: Handler): void {
    const begun = this.assembler(handler).begin(request);
    if ("error" in begun && typeof request?.requestId === "number") {
      this.reply(handler, request.requestId, { saved: false, error: begun.error });
    }
  }

  async chunk(
    chunk: Partial<MediaSaveChunk> | undefined,
    handler: Handler,
    documentUri: vscode.Uri,
  ): Promise<void> {
    const assembler = this.assemblers.get(handler);
    if (!assembler) {
      if (typeof chunk?.requestId === "number") {
        this.reply(handler, chunk.requestId, {
          saved: false,
          error: "Unknown media save request",
        });
      }
      return;
    }
    const result = assembler.chunk(chunk);
    if ("error" in result) {
      if (typeof chunk?.requestId === "number") {
        this.reply(handler, chunk.requestId, { saved: false, error: result.error });
      }
      return;
    }
    if (!result.done) return;
    await this.finish(result.save, handler, documentUri);
  }

  dispose(handler: Handler): void {
    this.assemblers.get(handler)?.clear();
    this.assemblers.delete(handler);
  }

  /**
   * Write an assembled media value through the normal VS Code save dialog. The page supplies
   * only a suggested basename; the dialog decides the directory, and the host writes the exact
   * bytes.
   */
  private async finish(
    save: CompletedMediaSave,
    handler: Handler,
    documentUri: vscode.Uri,
  ): Promise<void> {
    const safeName = sanitizeMediaFileName(save.fileName);
    const extension = extname(safeName).replace(/^\./, "");
    try {
      const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(documentUri, "..", safeName),
        filters: extension ? { Media: [extension] } : undefined,
      });
      if (!target) {
        this.reply(handler, save.requestId, { saved: false, cancelled: true });
        return;
      }
      await vscode.workspace.fs.writeFile(target, save.bytes);
      this.reply(handler, save.requestId, { saved: true, path: target.fsPath });
    } catch (error) {
      this.reply(handler, save.requestId, {
        saved: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
