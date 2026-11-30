export function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, resolve };
}

export async function waitForSignal(signal: AbortSignal | undefined) {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    signal?.addEventListener("abort", () => resolve(), { once: true });
  });
}

export async function waitForGate(
  held: { promise: Promise<void> },
  signal: AbortSignal | undefined,
) {
  await Promise.race([held.promise, waitForSignal(signal)]);
}
