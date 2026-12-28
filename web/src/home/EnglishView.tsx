import { loadPanel } from "@/loadPanel";

export type { EnglishWorkspaceViewProps as EnglishViewProps } from "@/english/EnglishWorkspaceView";

// The home barrel is a startup dependency. Keep even the English styles behind this import.
export const EnglishView = loadPanel(() =>
  import("@/english/EnglishWorkspaceView").then((module) => module.EnglishWorkspaceView),
);
