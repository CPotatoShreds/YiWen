import { queryOptions } from "@tanstack/react-query";
import { api } from "./api";

export function scenarioQuery<T>(path: string) {
  return queryOptions({
    queryKey: ["scenarios", path],
    queryFn: ({ signal }) => api<T>(path, { signal }),
  });
}
