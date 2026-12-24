import {
  hook,
  type ToolExecutionResult,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { MemoryController } from "./controller";
import type { Rejection } from "./sync/journal";
import type { MemoryMode } from "./types";

export function createMemoryHooks(memory: MemoryController, mode: MemoryMode) {
  return hook(ToolTask, {
    beforeTool: async (_call, api, context) => {
      await memory.startCall(mode, api, context);
      return undefined;
    },
    afterTool: async (_call, result, api, context) => {
      const settled = await memory.settleCall(api, context);
      if (settled === undefined) {
        const unsynchronized =
          !memory.isBound(api.conversationId) && result.isError !== true;
        return unsynchronized ? detachedResult(result) : undefined;
      }
      const { rejections, started } = settled;
      if (rejections.length === 0) return undefined;
      return rejectedResult(result, rejections, started);
    },
  });
}

function detachedResult(result: ToolExecutionResult): ToolExecutionResult {
  const text =
    "Shared memory was not attached when this command finished. Files it read in the memory directory may be outdated, and changes it made there are not shared. Read those files again before relying on them. Other command effects are unchanged.";
  return {
    ...result,
    output: [{ type: "text", text: `${text}\n\n` }, ...(result.output ?? [])],
    diagnostics: [
      ...(result.diagnostics ?? []),
      { severity: "warn", code: "memory_detached", message: text },
    ],
  };
}

function rejectedResult(
  result: ToolExecutionResult,
  rejections: readonly Rejection[],
  started: number,
): ToolExecutionResult {
  const outcome =
    result.isError === true
      ? "The command failed, and memory synchronization also failed"
      : "The command succeeded, but memory synchronization failed";
  const blocks = rejections.map((rejection) => {
    const timing =
      rejection.sequence <= started ? " before this command ran" : "";
    const [consequence, ...advice] = rejection.lines;
    const lines = [
      `${outcome} for ${rejection.path}${timing}.`,
      `${consequence} Other command effects are unchanged. Do not rerun it.`,
      ...advice,
    ];
    if (rejection.shared) {
      lines.push(
        "Several conversations use this directory, so the edit may come from another one.",
      );
    }
    return lines.join("\n");
  });
  const text = blocks.join("\n\n");
  return {
    ...result,
    isError: true,
    output: [{ type: "text", text: `${text}\n\n` }, ...(result.output ?? [])],
    diagnostics: [
      ...(result.diagnostics ?? []),
      ...rejections.map(({ path, summary }) => ({
        severity: "error" as const,
        code: "memory_sync_failed",
        message: `Memory synchronization failed for ${path}: ${summary}`,
      })),
    ],
  };
}
