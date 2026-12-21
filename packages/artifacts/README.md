# @aliou/pi-durable-artifacts

An artifact is a file an agent hands over as a deliverable: a report, a page, an image, a dataset. The extension gives artifacts an identity, versions, and a durable home. It does not render them; consumers do.

## Usage

Install the extension in a pi-durable Harness registry. The agent writes a file with any tool, then publishes it by path.

```ts
import { createArtifactsExtension } from "@aliou/pi-durable-artifacts";

registry.install(createArtifactsExtension());
```

### publish_artifact

| Parameter | Required | Meaning |
|---|---|---|
| `path` | yes | File in the agent's environment to publish. |
| `artifact` | no | Id of an existing artifact. Omitted: create a new artifact. |
| `title` | no | Display title. Defaults to the previous version's title, or the file name for a new artifact. |

The result states the artifact id and version. Publishing with an existing id adds a version; a revision of the same deliverable is never a second artifact.

### fetch_artifact

| Parameter | Required | Meaning |
|---|---|---|
| `artifact` | yes | Artifact id. |
| `version` | no | Defaults to the latest version in this conversation's manifest. |
| `path` | yes | Destination in the agent's environment. |

The copy is a working file: editing it does not update the artifact. To publish changes, the agent calls `publish_artifact` with the same artifact id.

## Manifest document

`ArtifactsDoc` has kind `artifacts.manifest`, version 1, conversation scope, rewindable history, and fork behavior `asOf`: a fork sees the artifacts as of its fork point and diverges from there.

```ts
type ArtifactVersion = {
  version: number;
  title: string;
  fileName: string;
  mimeType: string;
  size: number;
  storePath: string;
  sourcePath: string;
  callId: string;
  publishedAt: string;
};

type ArtifactsState = {
  artifacts: Record<string, { versions: ArtifactVersion[] }>;
};
```

`callId` is the model's tool call id for the publish; it appears on the tool call in the assistant message and on the tool result. `storePath` is relative to the store's `cwd`. Consumers read the manifest with `harness.snapshot(ArtifactsDoc, conversationId, context)` and each version's bytes from the store at `storePath`.

## Store layout

```text
<base>/<conversationId>/<artifactId>/<version>/<fileName>
<base>/<conversationId>/<artifactId>/<version>/meta.json
```

`meta.json` holds the `ArtifactVersion` fields plus `artifact` and `conversationId`, so artifacts stay discoverable from the store alone. The store is append-only: nothing deletes artifacts or versions.

## The store option

By default the store is a `PrefixedFileSystem` around the conversation's environment: published files sit under `.artifacts` in the agent's directory, and they last only as long as that environment does. Hosts that want artifacts to outlive the conversation pass a store:

```ts
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  createArtifactsExtension,
  PrefixedFileSystem,
} from "@aliou/pi-durable-artifacts";

registry.install(
  createArtifactsExtension({
    store: () => new NodeExecutionEnv({ cwd: "/srv/artifacts" }),
  }),
);
```

A fork reads its parent versions from the store, so parent and fork must resolve to the same store.

`store` receives the conversation id and the conversation's environment and returns any pi-durable `FileSystem`. The extension writes directly under the store's `cwd` with no extra directory level, so a host that wants artifacts under a directory of its own environment wraps it:

```ts
createArtifactsExtension({
  store: ({ env }) => new PrefixedFileSystem(env, "deliverables"),
});
```

`PrefixedFileSystem` resolves every path against its directory (`.artifacts` by default) before forwarding to the wrapped file system, and keeps the wrapped file system's `id`. An absolute directory is used as is. `joinPath` forwards its parts unchanged; the joined path is resolved when a file method later receives it. `listFiles` and `openFileSearch` are present only when the wrapped file system has them.
