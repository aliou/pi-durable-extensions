import {
  type ConversationId,
  hook,
  type ToolDiagnostic,
  type ToolExecutionResult,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { MemoryController } from "./controller";
import type { Rejection } from "./sync/journal";
import type { MemoryMode } from "./types";

const REJECTED_CODE = "memory_sync_failed";
const UNREADY_CODE = "memory_not_ready";

export function createMemoryHooks(memory: MemoryController, mode: MemoryMode) {
  return hook(ToolTask, {
    beforeTool: async (_call, api, context) => {
      try {
        await memory.startCall(mode, api, context);
      } catch (error) {
        logFailure(api.conversationId, error);
      }
      return undefined;
    },
    afterTool: async (call, result, api, context) => {
      const { conversationId } = api;
      let started = 0;
      let failure: string | undefined;
      try {
        started = await memory.settleCall(api, context);
      } catch (error) {
        logFailure(conversationId, error);
        failure = messageOf(error);
      }
      if (call.parent !== undefined) return undefined;
      const notes = memory
        .takeRejections(conversationId)
        .map((rejection) => rejectionNote(result, rejection, started));
      const reason = failure ?? memory.unreadyReason(conversationId);
      if (reason !== undefined) notes.push(unreadyNote(reason));
      return withNotes(result, notes);
    },
  });
}

function logFailure(conversationId: ConversationId, error: unknown): void {
  console.error(
    `Shared memory is unavailable to a tool call in conversation ${conversationId}: ${messageOf(error)}`,
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withNotes(
  result: ToolExecutionResult,
  notes: readonly ToolDiagnostic[],
): ToolExecutionResult | undefined {
  const diagnostics = result.diagnostics ?? [];
  const added = notes.filter(
    ({ message }) => !diagnostics.some((known) => known.message === message),
  );
  if (added.length === 0) return undefined;
  return { ...result, diagnostics: [...diagnostics, ...added] };
}

function unreadyNote(reason: string): ToolDiagnostic {
  return {
    severity: "warn",
    code: UNREADY_CODE,
    message: `Shared memory was not ready for this command: ${reason}. If the command changed files in the memory directory, those changes may not have been saved. Read those files again before relying on them. Other command effects are unchanged.`,
  };
}

function rejectionNote(
  result: ToolExecutionResult,
  rejection: Rejection,
  started: number,
): ToolDiagnostic {
  const outcome =
    result.isError === true
      ? "The command failed, and memory synchronization also failed"
      : "The command succeeded, but memory synchronization failed";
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
  return { severity: "warn", code: REJECTED_CODE, message: lines.join("\n") };
}
