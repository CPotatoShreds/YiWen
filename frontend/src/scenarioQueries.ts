import { queryOptions } from "@tanstack/react-query";
import { request } from "./api";

/** 走统一查询缓存（key 与 useApiQuery 一致），写请求后随 ["api"] 失效自动刷新。 */
export function scenarioQuery<T>(path: string) {
  return queryOptions({
    queryKey: ["api", path],
    queryFn: ({ signal }) => request<T>(path, { signal }),
  });
}
