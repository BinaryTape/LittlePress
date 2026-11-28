import { Blocks, BookOpen } from "lucide-react";
import { PlaygroundIcon } from "./PlaygroundIcon";

export const atlasUrl = "/atlas/";

/** LittlePress's tools, in the order the workspace rail lists them. */
export const surfaces = [
  {
    id: "playground",
    title: ["Playground", "Playground"],
    icon: PlaygroundIcon,
  },
  {
    id: "atlas",
    title: ["Atlas", "Atlas"],
    icon: Blocks,
  },
  {
    id: "docs",
    title: ["Docs", "文档"],
    icon: BookOpen,
  },
] as const;

export type SurfaceId = (typeof surfaces)[number]["id"];

/** Where a surface opens. The docs follow the interface language, so their address does not carry it. */
export function surfaceHref(id: SurfaceId): string {
  if (id === "playground") return "/playground";
  if (id === "atlas") return atlasUrl;
  return "/docs";
}
