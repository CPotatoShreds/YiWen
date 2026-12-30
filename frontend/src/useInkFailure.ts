import { useQuery } from "@tanstack/react-query";
import { scenarioQuery } from "./scenarioQueries";

export function useInkFailure(insufficient: boolean) {
  const { data } = useQuery({
    ...scenarioQuery<{ points: number }>("/llm/credits"),
    enabled: insufficient,
    staleTime: 0,
  });
  if (!insufficient) return "";
  const points = data?.points;
  if (points === undefined || points > 0) return "墨迹不足，请签到领取墨迹。";
  return `墨迹不足，当前余额 ${points.toLocaleString("zh-CN")} 墨迹。请签到领取墨迹。`;
}
