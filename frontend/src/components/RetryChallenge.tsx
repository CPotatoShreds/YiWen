import { useMutation } from "@tanstack/react-query";
import { api } from "../api";
import { rewriting, type Challenge } from "../useChallenge";
import { RefreshIcon } from "./icons";

export function RetryChallenge({ run }: { run: Challenge }) {
  const retry = useMutation({
    mutationFn: () => api(`/scenario-challenges/${run.id}/retry`, { method: "POST" }),
    retry: false,
  });
  if (!run.retryable || run.viewer_role === "owner" || rewriting(run)) return null;
  return <>
    <button type="button" className="btn btn-primary" disabled={retry.isPending} onClick={() => retry.mutate()}>
      <RefreshIcon size={15} />
      {retry.isPending ? "提交中…" : run.status === "failed" ? "同局重试" : "补写缺失视角"}
    </button>
    {retry.error && <p className="err" role="alert">{retry.error.message}</p>}
  </>;
}
