import { defineExtension } from "@earendil-works/pi-durable";
import { createMemorySection } from "./briefing";
import type { MemoryController } from "./controller";
import { createMemoryHooks } from "./hooks";
import { DREAMING_EXTENSION_NAME, MEMORY_EXTENSION_NAME } from "./names";

export { createMemoryController, type MemoryController } from "./controller";
export type { MemoryOptions, MemorySettings, MemoryTarget } from "./types";

export function createMemoryExtension(memory: MemoryController) {
  return defineExtension({
    name: MEMORY_EXTENSION_NAME,
    sections: [createMemorySection(memory, "standard")],
    hooks: [createMemoryHooks(memory, "standard")],
  });
}

export function createDreamingExtension(memory: MemoryController) {
  return defineExtension({
    name: DREAMING_EXTENSION_NAME,
    sections: [createMemorySection(memory, "dreaming")],
    hooks: [createMemoryHooks(memory, "dreaming")],
  });
}
