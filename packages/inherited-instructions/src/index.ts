import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  defineExtension,
  type PromptInput,
  section,
} from "@earendil-works/pi-durable";
import {
  type ContextFile,
  DEFAULT_CANDIDATES,
  loadContextFile,
  loadProjectContextFiles,
} from "./loader";
import {
  INHERITED_INSTRUCTIONS_EXTENSION_NAME,
  PROJECT_INSTRUCTIONS_SECTION_KEY,
} from "./names";

export {
  type ContextFile,
  DEFAULT_CANDIDATES,
  loadContextFile,
  loadProjectContextFiles,
} from "./loader";
export {
  INHERITED_INSTRUCTIONS_EXTENSION_NAME,
  PROJECT_INSTRUCTIONS_SECTION_KEY,
} from "./names";

export const PROJECT_INSTRUCTIONS_HEADER =
  "Project-specific instructions and guidelines:";

export type ExtraFile = {
  path: string;
  position?: "prepend" | "append";
};

export type InheritedInstructionsOptions = {
  candidates?: readonly string[];
  header?: string;
  extraFiles?: readonly ExtraFile[];
};

export type InheritedInstructionsOptionsResolver = (
  input: { conversationId: ConversationId },
  context: Context,
) => InheritedInstructionsOptions | Promise<InheritedInstructionsOptions>;

function escapeXmlAttribute(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
}

function renderProjectContext(
  header: string,
  files: readonly ContextFile[],
): string {
  return [
    header,
    ...files.map(
      ({ path, content }) =>
        `<project_instructions path="${escapeXmlAttribute(path)}">\n${content}\n</project_instructions>`,
    ),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

type LoadedExtraFile = {
  configuration: ExtraFile;
  file: ContextFile;
};

async function loadExtraFiles(
  fs: NonNullable<PromptInput["env"]>,
  extraFiles: readonly ExtraFile[],
  context: Context,
): Promise<LoadedExtraFile[]> {
  const files: LoadedExtraFile[] = [];
  for (const configuration of extraFiles) {
    const file = await loadContextFile(fs, configuration.path, context);
    if (file !== undefined) files.push({ configuration, file });
  }
  return files;
}

function mergeFiles(
  inherited: readonly ContextFile[],
  extra: readonly LoadedExtraFile[],
): ContextFile[] {
  const ordered = [
    ...extra
      .filter(({ configuration }) => configuration.position === "prepend")
      .map(({ file }) => file),
    ...inherited,
    ...extra
      .filter(
        ({ configuration }) =>
          (configuration.position ?? "append") === "append",
      )
      .map(({ file }) => file),
  ];
  const seen = new Set<string>();
  return ordered.filter((file) => {
    if (seen.has(file.path)) return false;
    seen.add(file.path);
    return true;
  });
}

export function createInheritedInstructionsExtension(
  resolveOptions: InheritedInstructionsOptionsResolver = () => ({}),
) {
  return defineExtension({
    name: INHERITED_INSTRUCTIONS_EXTENSION_NAME,
    sections: [
      section(
        PROJECT_INSTRUCTIONS_SECTION_KEY,
        async (input, context) => {
          const env = input.env;
          if (env === undefined) return undefined;
          const {
            candidates = DEFAULT_CANDIDATES,
            header = PROJECT_INSTRUCTIONS_HEADER,
            extraFiles,
          } = await resolveOptions(
            { conversationId: input.conversationId },
            context,
          );
          const inherited = await loadProjectContextFiles(
            env,
            { candidates },
            context,
          );
          const extra =
            extraFiles === undefined
              ? []
              : await loadExtraFiles(env, extraFiles, context);
          const files = mergeFiles(inherited, extra);
          if (files.length === 0) return undefined;
          return renderProjectContext(header, files);
        },
        { tag: false },
      ),
    ],
  });
}

export const InheritedInstructions = createInheritedInstructionsExtension();
