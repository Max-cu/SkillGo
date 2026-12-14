import {
  AlertTriangle, Check, Code2, Copy, KeyRound, Power, PowerOff, RotateCw, Trash2, Workflow, Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Breadcrumbs, EmptyState, PageTitle, TiltSurface } from "./components";
import type { Endpoint, EndpointCreated } from "./types";
import { useLoad } from "./useLoad";
import { endpointInvokePath } from "./skillDisplay";
import { endpointExamples } from "./endpointExamples";

function EndpointGuide({ endpoint, copiedKey, copy }: {
  endpoint: Endpoint;
  copiedKey?: string;
  copy: (key: string, label: string, value: string) => Promise<void>;
}) {
  const [step, setStep] = useState(0);
  const examples = endpointExamples(endpoint, window.location.origin);
  const example = examples[step] ?? examples[0];
  const key = `example-${endpoint.id}-${step}`;
  const copied = copiedKey === key;
  return <details className="endpoint-guide">
    <summary><Code2 size={14} />{examples.length > 1 ? "调用示例 · 提交、预览与下载" : "查看 cURL 调用示例"}</summary>
    <div>
      {examples.length > 1 && <div className="endpoint-steps" role="group" aria-label="调用步骤">
        {examples.map(({ title }, index) => <button type="button" key={title}
          aria-pressed={index === step} onClick={() => setStep(index)}>{index + 1} {title}</button>)}
      </div>}
      <p>{example.hint}</p>
      <pre><code>{example.code}</code></pre>
      <button className={`button ghost compact ${copied ? "copied" : ""}`} type="button"
        onClick={() => void copy(key, example.title + "示例", example.code)}>
        {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? "已复制" : "复制示例"}
      </button>
    </div>
  </details>;
}

function fallbackCopyText(value: string) {
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("Browser rejected the copy command");
}

export function EndpointsPage() {
  const { data: endpoints, setData, loading } = useLoad<Endpoint[]>("/endpoints", []);
  const [secret, setSecret] = useState<EndpointCreated | null>(null);
  const [endpointBusy, setEndpointBusy] = useState(false);
  const [endpointError, setEndpointError] = useState("");
  const [copyFeedback, setCopyFeedback] = useState<{ key: string; tone: "success" | "error"; message: string } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  async function copyText(key: string, label: string, value: string) {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        fallbackCopyText(value);
        copied = true;
      } catch {
        copied = false;
      }
    }
    setCopyFeedback({
      key,
      tone: copied ? "success" : "error",
      message: copied ? `${label}已复制到剪贴板` : `无法自动复制${label}，请选中内容后手动复制`,
    });
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopyFeedback(null), copied ? 2200 : 4200);
  }

  async function runEndpointAction(action: () => Promise<void>, errorMessage: string) {
    setEndpointBusy(true);
    setEndpointError("");
    try {
      await action();
    } catch (error) {
      setEndpointError(error instanceof Error ? error.message : errorMessage);
    } finally {
      setEndpointBusy(false);
    }
  }

  function updateEndpoint(endpoint: Endpoint, patch: Partial<Pick<Endpoint, "is_active" | "follow_latest">>) {
    return runEndpointAction(async () => {
      const updated = await api<Endpoint>(`/endpoints/${endpoint.id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setData((current) => current.map((item) => item.id === updated.id ? updated : item));
    }, "更新 API 端点失败");
  }

  async function rotate(endpoint: Endpoint) {
    await runEndpointAction(async () => {
      const updated = await api<EndpointCreated>(`/endpoints/${endpoint.id}/rotate-key`, { method: "POST" });
      setSecret(updated);
      setData((current) => current.map((item) => item.id === updated.id ? updated : item));
    }, "轮换 API 密钥失败");
  }

  async function removeEndpoint(endpoint: Endpoint) {
    if (!window.confirm(`确定删除“${endpoint.name}”吗？删除后原 API 密钥立即失效。已有任务和调用记录仍可在平台查看。`)) return;
    await runEndpointAction(async () => {
      await api<void>(`/endpoints/${endpoint.id}`, { method: "DELETE" });
      setData((current) => current.filter((item) => item.id !== endpoint.id));
      setSecret((current) => current?.id === endpoint.id ? null : current);
    }, "删除 API 端点失败");
  }

  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "API Endpoint" }]} />
    <div className="workspace-section-head"><h1>API Endpoint</h1></div>
    {endpointError && <p role="alert">{endpointError}</p>}
    {secret && <section className="secret-banner"><div><span className="eyebrow">新密钥 · 仅显示一次</span><strong>{secret.name}</strong><code>{secret.api_key}</code></div><button className={`button secondary ${copyFeedback?.key === "secret" && copyFeedback.tone === "success" ? "copied" : ""}`} onClick={() => void copyText("secret", "API Key", secret.api_key)}>{copyFeedback?.key === "secret" && copyFeedback.tone === "success" ? <Check size={16} /> : <Copy size={16} />}{copyFeedback?.key === "secret" && copyFeedback.tone === "success" ? "已复制" : "复制密钥"}</button></section>}
    {loading ? <div className="panel detail-loading" /> : endpoints.length ? <div className="endpoint-grid">{endpoints.map((endpoint) => {
      const path = endpointInvokePath(endpoint);
      const urlCopyKey = `url-${endpoint.id}`;
      const urlCopied = copyFeedback?.key === urlCopyKey && copyFeedback.tone === "success";
      return <TiltSurface className="endpoint-card-tilt" key={endpoint.id}><article className="panel endpoint-card">
        <header><div><h3>{endpoint.name}</h3><p>{endpoint.skill_name} · {endpoint.active_version ? `调用 v${endpoint.active_version}` : "暂无可用版本"}</p></div><span className={endpoint.is_active ? "endpoint-live" : "endpoint-off"}>{endpoint.is_active ? "运行中" : "已停用"}</span></header>
        <div className="endpoint-url"><code>POST {path}</code><button className={urlCopied ? "copied" : ""} type="button" title={urlCopied ? "调用地址已复制" : "复制调用地址"} aria-label={urlCopied ? "调用地址已复制" : "复制调用地址"} onClick={() => void copyText(urlCopyKey, "调用地址", `${window.location.origin}${path}`)}>{urlCopied ? <Check size={14} /> : <Copy size={14} />}</button></div>
        <EndpointGuide endpoint={endpoint} copiedKey={copyFeedback?.tone === "success" ? copyFeedback.key : undefined} copy={copyText} />
        <footer>
          <button className="button ghost compact" type="button" role="switch" aria-checked={endpoint.follow_latest}
            aria-label={`${endpoint.slug} 自动跟随新版`} disabled={endpointBusy}
            title={`开启后，新请求使用最新兼容的已发布版本。关闭后固定使用 v${endpoint.version}。`}
            onClick={() => void updateEndpoint(endpoint, { follow_latest: !endpoint.follow_latest })}>
            {endpoint.follow_latest ? "自动跟随新版" : `固定 v${endpoint.version}`}
          </button>
          <button className="button ghost compact" type="button" disabled={endpointBusy} onClick={() => void rotate(endpoint)}><RotateCw size={14} />轮换密钥</button>
          <button className={`button compact ${endpoint.is_active ? "danger" : "secondary"}`} type="button" disabled={endpointBusy}
            onClick={() => void updateEndpoint(endpoint, { is_active: !endpoint.is_active })}>{endpoint.is_active ? <PowerOff size={14} /> : <Power size={14} />}{endpoint.is_active ? "停用" : "启用"}</button>
          <button className="button danger compact" type="button" disabled={endpointBusy} onClick={() => void removeEndpoint(endpoint)}><Trash2 size={14} />删除</button>
        </footer>
      </article></TiltSurface>;
    })}</div> : <EmptyState icon={Zap} title="还没有 Endpoint" description="进入一个已发布且当前可运行的 Skill 版本，点击“发布为 API”。" />}
    {copyFeedback && <div className={`copy-toast ${copyFeedback.tone}`} role={copyFeedback.tone === "error" ? "alert" : "status"} aria-live="polite">{copyFeedback.tone === "success" ? <Check size={17} /> : <AlertTriangle size={17} />}<span>{copyFeedback.message}</span></div>}
  </>;
}

export function ComingSoonPage({ kind }: { kind: "runs" | "endpoints" | "credentials" }) {
  const copy = { runs: ["运行记录", "该模块尚未开放。"], endpoints: ["API Endpoint", "该模块尚未开放。"], credentials: ["连接与密钥", "该模块将在工具网关接入后开放，目前不会向 Skill 暴露外部凭据。"] }[kind];
  return <><Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: copy[0] }]} /><PageTitle eyebrow="规划中" title={copy[0]} description={copy[1]} /><EmptyState icon={kind === "endpoints" ? Code2 : kind === "credentials" ? KeyRound : Workflow} title="当前版本暂不可用" description="为避免误导，这个模块不会作为现有业务能力展示；完成权限和安全设计后再开放。" /></>;
}
