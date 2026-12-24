import type { ConversationId, TaskId } from "@earendil-works/pi-durable";

export type Rejection = {
  sequence: number;
  path: string;
  summary: string;
  lines: string[];
  shared: boolean;
};

type Entry = Rejection & { audience: Set<ConversationId> };
type Call = { conversationId: ConversationId; sequence: number };

export class RejectionJournal {
  readonly #conversations = new Set<ConversationId>();
  readonly #calls = new Map<TaskId, Call>();
  #sequence = 0;
  #entries: Entry[] = [];

  get conversationCount(): number {
    return this.#conversations.size;
  }

  join(conversationId: ConversationId): void {
    this.#conversations.add(conversationId);
  }

  leave(conversationId: ConversationId): void {
    this.#conversations.delete(conversationId);
    this.forgetCalls(conversationId);
    for (const { audience } of this.#entries) {
      audience.delete(conversationId);
      if (audience.size > 0) continue;
      for (const remaining of this.#conversations) audience.add(remaining);
    }
  }

  startCall(taskId: TaskId, conversationId: ConversationId): void {
    this.#calls.set(taskId, { conversationId, sequence: this.#sequence });
  }

  hasCall(taskId: TaskId): boolean {
    return this.#calls.has(taskId);
  }

  finishCall(taskId: TaskId): number {
    const sequence = this.#calls.get(taskId)?.sequence ?? 0;
    this.#calls.delete(taskId);
    return sequence;
  }

  forgetCalls(conversationId: ConversationId): void {
    for (const [taskId, call] of this.#calls) {
      if (call.conversationId === conversationId) this.#calls.delete(taskId);
    }
  }

  add(path: string, summary: string, lines: string[]): void {
    this.#sequence += 1;
    const running = [...this.#calls.values()].map(
      ({ conversationId }) => conversationId,
    );
    const replaced = this.#entries.find((entry) => entry.path === path);
    const audience = new Set([
      ...(running.length > 0 ? running : this.#conversations),
      ...(replaced?.audience ?? []),
    ]);
    this.#entries = this.#entries.filter((entry) => entry !== replaced);
    this.#entries.push({
      sequence: this.#sequence,
      path,
      summary,
      lines,
      shared: audience.size > 1,
      audience,
    });
  }

  take(conversationId: ConversationId): Rejection[] {
    const taken = this.#entries.filter(({ audience }) =>
      audience.delete(conversationId),
    );
    this.#entries = this.#entries.filter(({ audience }) => audience.size > 0);
    return taken;
  }
}
