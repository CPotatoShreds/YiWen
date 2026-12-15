import { api } from "./api";

export function challengeRequestId(): string {
  // getRandomValues 也适用于直接通过 HTTP 打开的部署。
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export async function startScenarioChallenge(
  rosterId: string, characterId: string, strategy: string, requestId: string,
): Promise<string> {
  const created = await api<{ id: string }>(`/scenario-rosters/${rosterId}/challenges`, {
    method: "POST",
    body: JSON.stringify({ character_id: characterId, strategy, request_id: requestId }),
  });
  return created.id;
}
