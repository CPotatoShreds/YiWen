import { useQuery } from "@tanstack/react-query";
import type { NarrationStatus } from "./components/ScenarioNarrative";
import type { ChallengeContext } from "./pages/ScenarioRosterDetail";
import type { Message } from "./scenarioModel";
import { scenarioQuery } from "./scenarioQueries";

export type Challenge = {
  id: string;
  status: string;
  failure_reason?: string;
  retryable?: boolean;
  derived?: { reason?: string };
  created_at?: string;
  is_trial?: boolean;
  scenario: ChallengeContext["scenario"];
  roster: { character_name: string };
  challenger: { character_id?: string; character_name: string };
  messages: Message[];
  won: boolean | null;
  roster_id: string;
  viewer_role?: "challenger" | "owner" | "both";
  god_unlocked?: boolean;
  narration_status?: NarrationStatus;
};

export function rewriting(run?: Challenge) {
  return Object.values(run?.narration_status ?? {}).includes("retrying");
}

export function useChallenge(id?: string) {
  return useQuery({
    ...scenarioQuery<Challenge>(`/scenario-challenges/${id}`),
    enabled: !!id,
    staleTime: 0,
    refetchInterval: ({ state: { data } }) =>
      data?.status === "resolving" || rewriting(data) ? 2000 : false,
  });
}
