import type { Cue } from "./script";

export type CueCopy = Pick<Cue, "lines" | "hint" | "example" | "title">;
const key = "ynfight-guide-copy";

export function readDemoCopy(): Record<string, CueCopy> {
  try {
    return JSON.parse(localStorage.getItem(key) || "{}") ?? {};
  } catch {
    return {};
  }
}

export function writeDemoCopy(copy: Record<string, CueCopy>) {
  localStorage.setItem(key, JSON.stringify(copy));
}
