import type { Character } from "./types";
import { useApiQuery } from "./useApiQuery";

export function useFighters(active = true) {
  const characters = useApiQuery<Character[]>("/creator/characters", active);
  const { data: abilities } = useApiQuery<{ id: string; name: string }[]>("/creator/abilities", active);
  const available = (characters.data ?? []).filter(c => c.ability_ids.length >= 1 && c.ability_ids.length <= 4);
  const names = new Map(abilities?.map(a => [a.id, a.name]));
  return { characters, available, names };
}
