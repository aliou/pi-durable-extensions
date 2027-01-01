# @aliou/pi-durable-session-title

## 0.4.1

### Patch Changes

- 99ba75f: Instructions that resolve to an empty or blank string now fail the admission with a failed launch outcome instead of being passed to the naming conversation.

## 0.4.0

### Minor Changes

- c05db74: The session title configuration resolver now accepts optional `instructions` for the naming conversation, defaulting to the extension's built-in instructions.

## 0.3.0

No changes in this release.

## 0.2.0

### Minor Changes

- 43f911c: Each extension now takes a configuration resolver instead of fixed options, so hosts can change model, timeout, and prompt configuration between operations without reinstalling the extension.

## 0.1.0

### Minor Changes

- 4a979dd: Initial release of the pi-durable extensions.
