import type { Context } from "@earendil-works/chord/context";
import {
  type ExecutionEnv,
  getOrThrow,
  type Result,
} from "@earendil-works/pi-durable/env";

export async function expectOk<TValue, TError>(
  pending: Promise<Result<TValue, TError>>,
): Promise<TValue> {
  const result = await pending;
  return getOrThrow(result);
}

export function joinPath(
  env: ExecutionEnv,
  parts: string[],
  context: Context,
): Promise<string> {
  return expectOk(env.joinPath(parts, context));
}
