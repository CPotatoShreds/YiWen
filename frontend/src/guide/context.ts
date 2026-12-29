import { createContext, useContext } from "react";
import type { User } from "../auth";
import type { Chapter } from "./script";

export type Progress = User["guide"];
type Guide = Progress & {
  active: boolean;
  intro: boolean;
  replay: Chapter | null;
  start: (chapter: Chapter) => void;
  go: (step: string, path?: string, pair?: number | null) => void;
  finish: () => void;
  draft: (key: string) => string;
  save: (key: string, value: string) => void;
};
export const Context = createContext<Guide>(null!);
export const useGuide = () => useContext(Context);
