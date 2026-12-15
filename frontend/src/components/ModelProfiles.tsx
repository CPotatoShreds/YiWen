import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { CheckIcon, PencilIcon, PlusIcon, TestTubeIcon, TrashIcon, XIcon } from "./icons";
import { PaperDialog } from "./Guide";
import { useConfirm } from "../useConfirm";
import type { LlmProfile } from "../types";

type Provider = { id: string; name: string; models: { id: string }[] };
type Wallet = { points: number; available: number; preference: "personal" | "platform"; checked_in: boolean };
type Usage = { id: string; points: number; date: string; attempts: {
  node: string; source: string; model: string; input: number | null; output: number | null;
  estimated: boolean; accepted: boolean;
}[] };

const EMPTY_FORM = { label: "", provider: "", api_key: "", model: "" };
const ACTION_LABELS: Record<string, string> = {
  ability: "奇术解析", battle: "对局推演", guess: "猜词", verify: "主动检定", inquiry: "关卡询问",
};
export default function ModelProfiles() {
  const confirm = useConfirm();
  const [profiles, setProfiles] = useState<LlmProfile[]>([]);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<LlmProfile | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<number | null>(null);
  const [testMsg, setTestMsg] = useState<{ id: number; ok: boolean; detail: string } | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [usage, setUsage] = useState<Usage[]>([]);
  const [savingWallet, setSavingWallet] = useState(false);
  const [loading, setLoading] = useState(true);
  const [usageError, setUsageError] = useState("");
  const load = useCallback(async () => {
    try {
      const [nextProfiles, catalog, balance] = await Promise.all([
        api<LlmProfile[]>("/llm-profiles"), api<Provider[]>("/llm/providers"), api<Wallet>("/llm/credits"),
      ]);
      setProfiles(nextProfiles);
      setProviders(catalog);
      setWallet(balance);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function changeWallet(path: string, method: string, preference?: Wallet["preference"]) {
    setSavingWallet(true);
    setErr("");
    try {
      setWallet(await api<Wallet>(path, {
        method, body: preference ? JSON.stringify({ preference }) : undefined,
      }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSavingWallet(false);
    }
  }

  async function loadUsage() {
    setUsageError("");
    try {
      setUsage(await api<Usage[]>("/llm/usage"));
    } catch (e) {
      setUsageError((e as Error).message);
    }
  }

  function openCreate() {
    setEditing(null);
    setForm({ ...EMPTY_FORM, provider: providers[0]?.id ?? "", model: providers[0]?.models[0]?.id ?? "" });
    setMsg("");
    setErr("");
    setFormOpen(true);
  }

  function openEdit(p: LlmProfile) {
    setEditing(p);
    setForm({ label: p.label, provider: providers.some((item) => item.id === p.provider) ? p.provider : "", api_key: "", model: p.model });
    setMsg("");
    setErr("");
    setFormOpen(true);
  }

  async function save() {
    if (form.api_key.trim() && !window.isSecureContext) {
      setErr("请通过 HTTPS 打开设置页，再提交模型密钥。");
      return;
    }
    setBusy(true);
    setErr("");
    setMsg("");
    const body = { ...form, label: form.label.trim(), api_key: form.api_key.trim() };
    try {
      const profile = await api<LlmProfile>(editing ? `/llm-profiles/${editing.id}` : "/llm-profiles", {
        method: editing ? "PUT" : "POST", body: JSON.stringify(body),
      });
      setFormOpen(false);
      setForm(EMPTY_FORM);
      setMsg(editing ? "方案已更新" : profile.is_active ? "方案已创建并激活" : "方案已创建");
      await load();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function activate(p: LlmProfile) {
    setErr("");
    setMsg("");
    try {
      await api(`/llm-profiles/${p.id}/activate`, { method: "POST" });
      setMsg(`已切换到「${p.label}」`);
      await load();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  async function remove(p: LlmProfile) {
    if (!(await confirm(`确认删除方案「${p.label}」？`))) return;
    setErr("");
    setMsg("");
    try {
      await api(`/llm-profiles/${p.id}`, { method: "DELETE" });
      setMsg("方案已删除");
      await load();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  async function test(p: LlmProfile) {
    setTesting(p.id);
    setTestMsg(null);
    try {
      const r = await api<{ ok: boolean; detail: string }>(`/llm-profiles/${p.id}/test`, { method: "POST", timeout: 45_000 });
      setTestMsg({ id: p.id, ok: r.ok, detail: r.detail });
    } catch (e: any) {
      setTestMsg({ id: p.id, ok: false, detail: e.message });
    } finally {
      setTesting(null);
    }
  }

  const selectedProvider = providers.find((p) => p.id === form.provider);
  const needsKey = !editing || editing.provider !== form.provider;
  const valid = form.label.trim() && selectedProvider?.models.some((m) => m.id === form.model) &&
    (!needsKey || form.api_key.trim());

  function onProviderChange(provider: string) {
    const model = providers.find((item) => item.id === provider)?.models[0]?.id ?? "";
    setForm((current) => ({ ...current, provider, model, api_key: "" }));
  }

  function closeForm() {
    setFormOpen(false);
    setForm(EMPTY_FORM);
  }

  return (
    <div className="panel rise">
      <div className="panel__head">
        <h3>模型配置</h3>
        <button className="btn btn-sm btn-primary" disabled={!providers.length} onClick={openCreate}>
          <PlusIcon size={14} />
          新建配置
        </button>
      </div>
      <p className="muted">自己的模型可用于奇术解析。涉及对方未看破奇术的推演与检定使用平台模型。</p>
      {wallet && (
        <div className="field" style={{ marginBlock: 16 }}>
          <div className="panel__head">
            <strong>可用点数 {wallet.available.toLocaleString("zh-CN")}</strong>
            <button type="button" className="btn btn-sm btn-ghost"
              disabled={wallet.checked_in || savingWallet}
              onClick={() => void changeWallet("/llm/credits/check-in", "POST")}>
              {wallet.checked_in ? "今日已签到" : "签到领取 30 点"}
            </button>
          </div>
          {wallet.available < wallet.points && <small className="muted">有 {wallet.points - wallet.available} 点正在结算。</small>}
          <label htmlFor="llm-preference">用量优先级</label>
          <select id="llm-preference" className="input" value={wallet.preference} disabled={savingWallet}
            onChange={(event) => void changeWallet("/llm/preference", "PUT", event.target.value as Wallet["preference"])}>
            <option value="personal">优先使用自己的模型</option>
            <option value="platform">优先使用平台点数</option>
          </select>
          <small className="muted">首选来源不可用时尝试另一来源。签到余额最多累计 300 点。平台模型按倍率汇总 Token，每 1,000 Token 折 1 点，向上取整。</small>
        </div>
      )}
      {loading ? <p className="muted">正在读取模型配置…</p> : profiles.length === 0 ? (
        <p className="muted">还没有配置方案。</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {profiles.map((p) => (
            <div
              key={p.id}
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 10,
                padding: "10px 12px",
                borderRadius: 12,
                border: p.is_active ? "1px solid color-mix(in srgb, var(--accent) 50%, transparent)" : "1px solid var(--line)",
                background: p.is_active ? "color-mix(in srgb, var(--accent) 6%, transparent)" : "var(--surface)",
              }}
            >
              <div style={{ flex: "1 1 10rem", minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <strong style={{ overflowWrap: "anywhere" }}>{p.label}</strong>
                  {p.is_active && (
                    <span
                      style={{
                        fontSize: 12,
                        whiteSpace: "nowrap",
                        fontWeight: 700,
                        color: "var(--accent)",
                        border: "1px solid color-mix(in srgb, var(--accent) 45%, transparent)",
                        borderRadius: 999,
                        padding: "0 8px",
                        lineHeight: 1.5,
                      }}
                    >
                      使用中
                    </span>
                  )}
                </div>
                <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                  {providers.find((item) => item.id === p.provider)?.name ?? p.provider} · {p.model}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginInlineStart: "auto" }}>
                {!p.is_active && p.base_url && (
                  <button className="btn btn-sm btn-ghost" onClick={() => activate(p)}>
                    <CheckIcon size={13} />
                    激活
                  </button>
                )}
                <button className="btn btn-sm btn-ghost" onClick={() => test(p)} disabled={!p.base_url || testing === p.id}>
                  <TestTubeIcon size={13} />
                  {testing === p.id ? "测试中" : "测试"}
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => openEdit(p)} aria-label={`编辑 ${p.label}`}>
                  <PencilIcon size={13} />
                </button>
                <button className="btn btn-sm btn-danger" onClick={() => remove(p)} aria-label={`删除 ${p.label}`}>
                  <TrashIcon size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {wallet && (
        <details style={{ marginBlockStart: 16 }} onToggle={(event) => { if (event.currentTarget.open) void loadUsage(); }}>
          <summary>最近用量</summary>
          {usageError ? <p className="err">{usageError}</p> : usage.length ? (
            <ul>
              {usage.map((entry) => (
                <li key={entry.id}>
                  <strong>{ACTION_LABELS[entry.id.split(":")[0]] ?? "模型调用"} · {entry.points} 点</strong>
                  <span className="muted"> · {new Date(entry.date).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</span>
                  <ul>
                    {entry.attempts.map((attempt, index) => (
                      <li key={`${attempt.node}-${index}`}>
                        {attempt.model} · {attempt.source === "personal" ? "自配" : "平台"}
                        {attempt.input === null || attempt.output === null ? " · 用量未回报" :
                          ` · 输入 ${attempt.input} / 输出 ${attempt.output} Token`}
                        {attempt.estimated && "（估算）"}{!attempt.accepted && " · 未计入点数"}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          ) : <p className="muted">暂无用量记录。</p>}
        </details>
      )}
      {testMsg && (
        <p className={testMsg.ok ? "summary" : "err"} style={{ marginTop: 10 }}>
          {testMsg.detail}
        </p>
      )}
      {msg && <p className="summary" style={{ marginTop: 10 }}>{msg}</p>}
      {err && !formOpen && <p className="err" style={{ marginTop: 10 }}>{err}</p>}

      {formOpen && (
        <PaperDialog className="modal" label={editing ? `编辑方案「${editing.label}」` : "新建配置方案"} close={() => { if (!busy) closeForm(); }} dismissOnBackdrop>
          <div className="modal__head">
            <h3>{editing ? `编辑方案「${editing.label}」` : "新建配置方案"}</h3>
            <button type="button" className="modal__close" onClick={closeForm} aria-label="关闭" disabled={busy}>
              <XIcon size={16} />
            </button>
          </div>
          <form onSubmit={event => { event.preventDefault(); if (!busy && valid) void save(); }}>
            <div className="field">
              <label htmlFor="llm-profile-name">方案名称</label>
              <input
                id="llm-profile-name" className="input" maxLength={50}
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
                placeholder="如：我的 DeepSeek"
                data-dialog-focus
              />
            </div>
            <div className="field">
              <label htmlFor="llm-profile-provider">提供方</label>
              <select id="llm-profile-provider" className="input" value={form.provider} onChange={(e) => onProviderChange(e.target.value)}>
                {!form.provider && <option value="">选择官方厂商</option>}
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="llm-profile-key">API 密钥</label>
              <input
                id="llm-profile-key" className="input"
                type="password" autoComplete="off"
                value={form.api_key}
                onChange={(e) => setForm({ ...form, api_key: e.target.value })}
                placeholder={needsKey ? "填写该厂商的密钥" : "留空保留已保存的密钥"}
              />
            </div>
            <div className="field">
              <label htmlFor="llm-profile-model">默认模型</label>
              <select id="llm-profile-model" className="input" value={form.model}
                onChange={(event) => setForm({ ...form, model: event.target.value })}>
                {!selectedProvider?.models.some((item) => item.id === form.model) &&
                  <option value={form.model}>选择可用模型</option>}
                {selectedProvider?.models.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
              </select>
            </div>
            {err && <p className="err" role="alert" style={{ marginTop: 2 }}>{err}</p>}
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={closeForm} disabled={busy}>
                作罢
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || !valid}>
                <CheckIcon size={15} />
                {busy ? "保存中…" : "保存"}
              </button>
            </div>
          </form>
        </PaperDialog>
      )}
    </div>
  );
}
