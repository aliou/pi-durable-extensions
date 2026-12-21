import type { Context } from "@earendil-works/chord/context";
import {
  err,
  type FileSystem,
  ok,
  type Result,
} from "@earendil-works/pi-durable/env";

const CHUNK_SIZE = 1_048_576;

export async function copyFile(
  source: FileSystem,
  sourcePath: string,
  destination: FileSystem,
  destinationPath: string,
  context: Context,
): Promise<Result<number, Error>> {
  const opened = await source.openBinaryReader(sourcePath, undefined, context);
  if (!opened.ok) return err(opened.error);
  const reader = opened.value;
  try {
    const info = await reader.info(context);
    if (!info.ok) return err(info.error);
    const size = info.value.size;
    const started = await destination.writeFile(
      destinationPath,
      new Uint8Array(),
      context,
    );
    if (!started.ok) return err(started.error);
    let offset = 0;
    while (offset < size) {
      const chunk = await reader.read(offset, CHUNK_SIZE, context);
      if (!chunk.ok) return err(chunk.error);
      if (chunk.value.length === 0) break;
      const appended = await destination.appendFile(
        destinationPath,
        chunk.value,
        context,
      );
      if (!appended.ok) return err(appended.error);
      offset += chunk.value.length;
    }
    return ok(offset);
  } finally {
    await reader.close(context);
  }
}
