import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import {
  type ContextView,
  type PromptInput,
  SystemEntry,
  section,
} from "@earendil-works/pi-durable";
import type { MemoryController } from "./controller";
import { DREAMING_INSTRUCTIONS } from "./dreaming/instructions";
import type { DreamRun } from "./dreaming/run";
import { STANDARD_INSTRUCTIONS } from "./instructions";
import { dailyDate, INDEX_PATH, memoryFileKind, STATE_PATH } from "./layout";
import { SECTION_KEYS } from "./names";
import type { WorkingCopy } from "./sync/working-copy";
import type { MemoryMode } from "./types";

const BRIEFED_NOTES = 3;
const IDENTITY_LENGTH = 12;

export function createMemorySection(
  memory: MemoryController,
  mode: MemoryMode,
) {
  const key = SECTION_KEYS[mode];
  return section(
    key,
    async (input: PromptInput, context) => {
      const { conversationId, env } = input;
      const { extensions } = input.agent;
      const copy = await memory.bind(
        mode,
        { conversationId, env, extensions },
        context,
      );
      const header = renderHeader(copy);
      const shown = input.shown[key];
      if (shown?.includes(header)) {
        memory.admit(conversationId);
        const view = await memory.view(conversationId, context);
        if (!rebuildsHeader(view)) return shown;
      }
      const briefing = await renderBriefing(copy, header, context);
      memory.admit(conversationId);
      return briefing;
    },
    { tag: false },
  );
}

function rebuildsHeader({ head, entries }: ContextView): boolean {
  if (head === undefined) return false;
  return !entries.some((entry) => SystemEntry.is(entry) && entry.id > head.id);
}

function renderHeader({ directory, local, store, run }: WorkingCopy): string {
  const identity = createHash("sha256")
    .update(JSON.stringify([local.namespace, store.namespace]))
    .digest("hex")
    .slice(0, IDENTITY_LENGTH);
  const lines = [
    `Memory directory: ${escapeText(directory)}`,
    `Memory identity: ${identity}`,
  ];
  if (run !== undefined) lines.push(`Review cutoff: ${run.cutoff}`);
  return `${lines.join("\n")}\n`;
}

async function renderBriefing(
  copy: WorkingCopy,
  header: string,
  context: Context,
): Promise<string> {
  const { paths } = await copy.store.list(context);
  const notes = paths
    .filter((path) => dailyDate(path) !== undefined)
    .reverse()
    .slice(0, BRIEFED_NOTES);
  const parts = [
    copy.mode === "dreaming" ? DREAMING_INSTRUCTIONS : STANDARD_INSTRUCTIONS,
    header + (copy.run === undefined ? "" : renderRun(copy.run)),
  ];
  for (const path of [INDEX_PATH, ...notes]) {
    const file = await copy.store.read(path, context);
    if (file === undefined) continue;
    const text = escapeText(new TextDecoder().decode(file.bytes));
    parts.push(`<memory_file path="${path}">\n${text}\n</memory_file>`);
  }
  const preferences: string[] = [];
  for (const path of paths) {
    if (memoryFileKind(path) !== "preference") continue;
    const displayed = await copy.displayPath(path, context);
    preferences.push(`- ${escapeText(displayed)}`);
  }
  if (preferences.length > 0) {
    parts.push(["Preference files:", ...preferences].join("\n"));
  }
  return parts.join("\n\n");
}

function renderRun(run: DreamRun): string {
  const lines = [
    `Previous run: ${run.lastRun ?? "none recorded"}`,
    `Topic removals left: ${run.remainingRemovals}`,
  ];
  if (run.problem !== undefined) {
    lines.push(
      `${STATE_PATH} cannot be used: ${escapeText(run.problem)}. Leave it as it is and report this. The selection below ignores it.`,
    );
  }
  const selected = run.selected.map((path) => `- ${escapeText(path)}`);
  lines.push("Topic files to verify:", ...selected);
  if (selected.length === 0) lines.push("(none)");
  return lines.join("\n");
}

function escapeText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
