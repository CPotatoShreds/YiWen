import { useQuery } from "@tanstack/react-query";
import { scenarioQuery } from "../scenarioQueries";
import type { Panel } from "../guessModel";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { SealStamp } from "../components/Ornaments";
import { BookIcon, ChevronRightIcon } from "../components/icons";
import { ScenarioManuscript, type NarrationStatus } from "../components/ScenarioNarrative";
import { BackButton } from "../components/PageShell";
import { isInProgress, type ScenarioHistoryItem } from "../scenarioModel";
import { formatShortDateTime } from "../datetime";

type Challenge = {
  id: string;
  status: string;
  created_at?: string;
  is_trial?: boolean;
  roster: { character_name: string };
  challenger: { character_name: string };
  messages: { role: string; text?: string; challenger_text?: string; guardian_text?: string; omniscient?: string; created_at?: string }[];
  won: boolean | null;
  viewer_role?: "challenger" | "owner" | "both";
  derived?: { achieved?: boolean; reason?: string };
  narration_status?: NarrationStatus;
};
type RosterContext = {
  scenario: { name: string; subtitle: string; slug: string };
  roster: { character_name: string };
  viewer_role?: "challenger" | "owner" | "both";
  my_progress?: Panel | null;
  my_challenges: ScenarioHistoryItem[];
};

const verdictOf = (item: ScenarioHistoryItem): { text: string; tone: string } => {
  if (isInProgress(item.status)) return { text: "尚未成卷", tone: "is-pending" };
  if (item.status === "failed") return { text: "未能成卷", tone: "is-void" };
  return item.won ? { text: "胜", tone: "is-won" } : { text: "负", tone: "is-lost" };
};

/**
 * 记录阅读页（账册行阅）：本刻印的逐局簿册——每局一行，选中的一局就地展开为行迹书页。
 * 单主视角、推演门控与对战页同规则（未看破全部只见己方叙述；刻印始终只见自己）。
 */
export default function ScenarioRecords() {
  const { scenarioSlug, rosterId, levelId } = useParams();
  const path = levelId ? `/levels/${levelId}` : `/scenarios/${scenarioSlug}/rosters/${rosterId}`;
  const [params, setParams] = useSearchParams();
  const { data: context, error: contextError } = useQuery(scenarioQuery<RosterContext>(path));
  const selected = params.get("run");

  // 只列当前访问者自己的对局。刻印作者在此看到的自然只有自己的试炼局——
  // 他人来打的战绩不对作者开放（作者视角只有刻印正文，见后端 challenge_detail）。
  const items = context?.my_challenges ?? [];
  const newest = items.length ? items[0].id : null;
  const activeId = items.find(item => item.id === selected)?.id ?? newest;
  const unlocked = !!context?.my_progress?.cracked_cards.length && context.my_progress.cracked_cards.every(card => card.cracked);
  const { data: detail, isLoading: loadingDetail, error: detailError } = useQuery({
    ...scenarioQuery<Challenge>(`/scenario-challenges/${activeId}`),
    queryKey: ["scenarios", "record", activeId ?? "", String(unlocked)],
    enabled: !!activeId,
    refetchInterval: ({ state: { data } }) => data?.status === "resolving" ||
      Object.values(data?.narration_status ?? {}).includes("retrying") ? 2000 : false,
  });
  const error = contextError?.message || detailError?.message;
  if (!context)
    return error ? <p className="err">{error}</p> : <div className="skeleton" style={{ height: 320 }} />;

  const backHref = `${path}?pair=23`;
  // 视角按当前这场 challenge 的 viewer_role 定：owner 只表示「你是不是这套刻印的作者」，
  // 自己打自己的刻印会是 both，推演与双方正文一起呈。
  const own: "challenger" | "guardian" | "both" =
    detail?.viewer_role === "both" ? "both" : detail?.viewer_role === "owner" ? "guardian" : "challenger";
  const ownLabel = own === "guardian" ? detail?.roster.character_name ?? "" : detail?.challenger.character_name ?? "";
  const inProgress = detail ? isInProgress(detail.status) : false;

  return (
    <section className="panel world-story scenario-challenge">
      <BackButton to={backHref} label="返回线索与记录" />
      <header className="scenario-challenge__masthead">
        <div>
          <h1>{context.scenario.name} · 往期记录</h1>
          <p className="muted">{context.scenario.subtitle}</p>
        </div>
        <span className="muted">
          <BookIcon size={14} /> 共 {items.length} 局
        </span>
      </header>
      {!items.length ? (
        <div className="records-empty">
          <p className="muted">尚无记录。完成第一场对局后，本册会从第一笔写起。</p>
        </div>
      ) : (
        <div className="records-ledger" role="list">
          {items.map((item) => {
            const open = item.id === activeId;
            const verdict = verdictOf(detail?.id === item.id ? { ...item, status: detail.status, won: detail.won } : item);
            return (
              <div className={`records-row${open ? " is-open" : ""}`} role="listitem" key={item.id}>
                <button
                  type="button"
                  className="records-row__hit"
                  aria-expanded={open}
                  onClick={() => setParams(open ? {} : { run: item.id }, { replace: true })}
                >
                  <span className="records-row__main">
                    <strong className="records-row__who">
                      {item.challenger_character_name || "未知挑战者"}
                    </strong>
                    <small className="records-row__strategy">
                      {item.strategy || "跳过策略，由奇人自行应对"}
                    </small>
                  </span>
                  <span className="records-row__time">{formatShortDateTime(item.created_at)}</span>
                  <span className={`records-row__verdict ${verdict.tone}`}>{verdict.text}</span>
                  <span className="records-row__arrow" aria-hidden="true">
                    <ChevronRightIcon size={16} />
                  </span>
                </button>
                {open && (
                  <div className="records-row__folio">
                    {loadingDetail && !detail ? (
                      <div className="skeleton" style={{ height: 220 }} />
                    ) : detail ? (
                      <>
                        {inProgress && (
                          <p className="muted">
                            本局尚未成卷，实时战况在 <Link to={`${path}/battle?run=${item.id}`}>推演页</Link>。
                          </p>
                        )}
                        <ScenarioManuscript
                          messages={detail.messages}
                          own={own}
                          ownLabel={ownLabel}
                          guardianLabel={detail.roster.character_name}
                          narrationStatus={detail.narration_status}
                          title="本场推演"
                          note={detail.won === null ? "尚未成卷" : "本场结局已记录"}
                          emptyText="本场推演仍在生成。"
                        />
                        {detail.won !== null && (
                          <div className={`records-verdict ${detail.won ? "is-won" : "is-lost"}`}>
                            <span className="records-verdict__seal">
                              <SealStamp char={detail.won ? "胜" : "负"} size={34} />
                            </span>
                            <div>
                              <strong>{detail.won ? "对局目标已达成" : "对局目标未达成"}</strong>
                              {detail.derived?.reason && <p>{detail.derived.reason}</p>}
                            </div>
                          </div>
                        )}
                      </>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && <p className="err">{error}</p>}
    </section>
  );
}
