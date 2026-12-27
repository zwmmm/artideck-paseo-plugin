export const artifactFiles = {
  document: ["doc.xml", "pages.json"],
  artboard: ["canvas.json"],
  html: ["index.html"],
  slides: ["deck.xml"],
  whiteboard: ["scene.excalidraw"],
  verify: ["verify.xml"],
  report: ["report.tsx"],
  storyboard: ["storyboard.xml"],
  table: ["columns.json", "rows.jsonl"],
} as const;

export type ArtifactType = keyof typeof artifactFiles;
export const artifactTypes = Object.keys(artifactFiles) as ArtifactType[];
