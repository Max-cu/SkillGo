import {
  AlertTriangle, ArrowRight, Check, CloudUpload, Copy, FileCheck2, LockKeyhole, MessageSquareText,
  Play, RotateCw, Sparkles, Trash2, UploadCloud, Workflow, Wifi, WifiOff, Zap,
} from "lucide-react";
import { FormEvent, useEffect, useRef, useState, type ChangeEvent } from "react";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import {
  Breadcrumbs, EmptyState, PageTitle, skillTypeLabels, StatusBadge, TiltSurface, visibilityLabels,
} from "./components";
import { Link, useNavigate, useParams } from "./router";
import { isValidSkillSlug, normalizeSkillSlug } from "./skillMetadata";
import type { EndpointCreated, Skill, SkillPackageAnalysis, SkillVersion, Visibility } from "./types";
import { useLoad } from "./useLoad";
import { endpointInvokePath, formatPackageSize } from "./skillDisplay";

const maxSkillPackageBytes = 50 * 1024 * 1024;

const skillPackageNetworkHint =
  "Skill 包上传连接被中断或被网关拒绝。这通常不是 ZIP 格式错误：当前网络可能会拦截包含 .py、.js、.sh 等脚本的压缩包。请检查网络后重试，或改用不含可执行脚本的纯指令型 Skill。";

function skillPackageErrorMessage(reason: unknown, fallback = "Skill 包上传失败") {
  if (reason instanceof ApiError) {
    if (reason.status === 0 || (reason.status === 400 && reason.message === "请求失败 (400)")) {
      return skillPackageNetworkHint;
    }
    return reason.message;
  }
  if (reason instanceof TypeError || (reason instanceof Error && /failed to fetch|networkerror|network request failed/i.test(reason.message))) {
    return skillPackageNetworkHint;
  }
  return reason instanceof Error ? reason.message : fallback;
}

function SkillPackagePicker({ file, onChange, busy = false, busyLabel = "正在上传和校验…", compact = false, required = false }: {
  file: File | null;
  onChange: (file: File | null) => void;
  busy?: boolean;
  busyLabel?: string;
  compact?: boolean;
  required?: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const [problem, setProblem] = useState("");

  function acceptFile(selected: File | null, input?: HTMLInputElement) {
    setProblem("");
    if (!selected) {
      onChange(null);
      return;
    }
    if (!selected.name.toLowerCase().endsWith(".zip")) {
      if (input) input.value = "";
      onChange(null);
      setProblem("请选择 .zip 格式的 Skill 包");
      return;
    }
    if (selected.size > maxSkillPackageBytes) {
      if (input) input.value = "";
      onChange(null);
      setProblem("ZIP 包不能超过 50 MB");
      return;
    }
    onChange(selected);
  }

  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    acceptFile(event.target.files?.[0] || null, event.target);
  }

  const className = ["upload-drop", "package-picker", compact ? "compact-drop" : "", file ? "selected" : "", dragging ? "dragging" : "", busy ? "busy" : ""].filter(Boolean).join(" ");
  return <label className={className} onDragEnter={(event) => { event.preventDefault(); setDragging(true); }} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragging(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }} onDrop={(event) => { event.preventDefault(); setDragging(false); if (!busy) acceptFile(event.dataTransfer.files?.[0] || null); }}>
    <span className="package-picker-icon">{busy ? <RotateCw className="spin-icon" /> : file ? <FileCheck2 /> : <CloudUpload />}</span>
    <span className="package-picker-copy" aria-live="polite">
      <strong title={file?.name}>{file ? file.name : "选择 Skill ZIP"}</strong>
      <span>{file ? `${formatPackageSize(file.size)} · ZIP 包 · 待上传` : "最大 50 MB；兼容标准 SKILL.md 与 SkillGo 扩展包"}</span>
    </span>
    <span className="package-picker-action">{busy ? busyLabel : file ? "已选择，点击可更换" : "点击选择或拖入 ZIP"}</span>
    {problem && <span className="package-picker-error">{problem}</span>}
    <input name="package" type="file" accept=".zip,application/zip" aria-label="选择 Skill ZIP 包" required={required} disabled={busy} onChange={selectFile} />
  </label>;
}

export function MySkillsPage() {
  const { data: skills, loading } = useLoad<Skill[]>("/skills/mine", []);
  return <><Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "我的 Skill" }]} /><div className="workspace-section-head"><h1>我的 Skill</h1><Link className="button primary compact" to="/app/skills/new"><UploadCloud size={16} />上传 Skill</Link></div>{loading ? <div className="workspace-grid compact loading-grid"><i /><i /><i /></div> : skills.length ? <div className="workspace-grid compact">{skills.map((skill) => <TiltSurface className="workspace-skill-tilt" key={skill.id}><Link className="workspace-skill" to={`/app/skills/${skill.id}`}><div className="workspace-skill-head"><span className="skill-icon"><Workflow /></span><StatusBadge status={skill.latest_status} /></div><h3>{skill.name}</h3><p>{skill.summary}</p><footer><span>{visibilityLabels[skill.visibility]}</span><span>{skill.latest_version ? `v${skill.latest_version}` : "等待上传版本"}</span></footer></Link></TiltSurface>)}</div> : <EmptyState title="开始创建你的 Skill" description="选择一个 Skill ZIP，平台会解析内容并自动生成社区资料。" action={<Link className="button primary" to="/app/skills/new">上传 Skill</Link>} />}</>;
}

export function NewSkillPage() {
  const navigate = useNavigate();
  const analysisRequest = useRef(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysis, setAnalysis] = useState<SkillPackageAnalysis | null>(null);
  const [packageFile, setPackageFile] = useState<File | null>(null);
  const [draft, setDraft] = useState({
    name: "",
    slug: "",
    summary: "",
    description: "",
    category: "productivity",
    visibility: "private" as Visibility
  });

  function updateDraft(field: keyof typeof draft, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  async function selectPackage(file: File | null) {
    const requestId = ++analysisRequest.current;
    setPackageFile(file);
    setAnalysis(null);
    setError("");
    if (!file) {
      setAnalysisBusy(false);
      return;
    }
    setAnalysisBusy(true);
    const body = new FormData();
    body.set("package", file);
    try {
      const result = await api<SkillPackageAnalysis>("/skills/analyze-package", { method: "POST", body });
      if (analysisRequest.current !== requestId) return;
      setAnalysis(result);
      setDraft((current) => ({
        ...current,
        name: result.name,
        slug: normalizeSkillSlug(result.slug, result.name, file.name),
        summary: result.summary,
        description: result.description,
        category: result.category
      }));
    } catch (reason) {
      if (analysisRequest.current !== requestId) return;
      setError(skillPackageErrorMessage(reason, "无法识别这个 ZIP"));
    } finally {
      if (analysisRequest.current === requestId) setAnalysisBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const normalizedSlug = normalizeSkillSlug(draft.slug, draft.name, packageFile?.name || "");
      if (normalizedSlug !== draft.slug) setDraft((current) => ({ ...current, slug: normalizedSlug }));
      const skill = await api<Skill>("/skills", { method: "POST", body: JSON.stringify({ ...draft, slug: normalizedSlug, icon: "sparkles" }) });
      if (packageFile) {
        const upload = new FormData(); upload.set("package", packageFile);
        try { await api(`/skills/${skill.id}/versions`, { method: "POST", body: upload }); }
        catch (reason) {
          const uploadError = skillPackageErrorMessage(reason, "版本上传失败");
          navigate(`/app/skills/${skill.id}?upload_error=${encodeURIComponent(`Skill 已创建，但 ZIP 上传失败：${uploadError}`)}`);
          return;
        }
      }
      navigate(`/app/skills/${skill.id}`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "创建失败"); }
    finally { setBusy(false); }
  }
  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "我的 Skill", to: "/app/skills" }, { label: "创建 Skill" }]} />
    <PageTitle eyebrow="NEW SKILL" title="上传 Skill" description="先选择 ZIP，平台会理解 Skill 内容并自动填写资料，你只需要确认。" />
    <form className="editor-form" onSubmit={submit}>
      <section className="form-section upload-first-section">
        <div><span className="form-step">01</span><h2>选择 Skill 包</h2><p>支持标准 Agent Skill ZIP，也支持包含 SkillGo 运行配置的扩展包。</p></div>
        <div>
          <SkillPackagePicker file={packageFile} onChange={selectPackage} busy={analysisBusy || busy} busyLabel={analysisBusy ? "AI 正在理解这个 Skill…" : "正在创建并上传…"} />
          {analysis && <div className={`package-analysis ${analysis.source}`} aria-live="polite">
            <span>{analysis.source === "ai" ? <Sparkles /> : <FileCheck2 />}</span>
            <div><strong>{analysis.source === "ai" ? "AI 已完成资料预填" : "已从 Skill 包提取资料"}</strong><p>{analysis.package_format === "agent-skill" ? "标准 Agent Skill" : "SkillGo 扩展包"} · v{analysis.version}{analysis.model_name ? ` · ${analysis.model_name}` : ""}</p></div>
            <Check />
            {analysis.warnings.map((warning) => <small key={warning}>{warning}</small>)}
          </div>}
        </div>
      </section>
      <section className="form-section">
        <div><span className="form-step">02</span><h2>确认基本信息</h2><p>AI 生成的内容只是建议，发布前你可以修改任何字段。</p></div>
        <div className="form-fields">
          <label>Skill 名称<input name="name" required minLength={2} value={draft.name} onChange={(event) => updateDraft("name", event.target.value)} placeholder="选择 ZIP 后自动生成" /></label>
          <label>唯一标识<input name="slug" required minLength={3} maxLength={80} value={draft.slug} aria-invalid={Boolean(draft.slug) && !isValidSkillSlug(draft.slug)} onChange={(event) => updateDraft("slug", event.target.value)} onBlur={() => updateDraft("slug", normalizeSkillSlug(draft.slug, draft.name, packageFile?.name || ""))} placeholder="skill-name" /><small className="field-hint">仅使用小写英文字母、数字和连字符；非法内容会自动转换。</small></label>
          <label className="wide">一句话简介<textarea name="summary" required minLength={10} maxLength={280} rows={2} value={draft.summary} onChange={(event) => updateDraft("summary", event.target.value)} placeholder="选择 ZIP 后由 AI 总结它解决的问题和输出。" /></label>
          <label>分类<select name="category" value={draft.category} onChange={(event) => updateDraft("category", event.target.value)}><option value="productivity">效率工具</option><option value="writing">内容写作</option><option value="document">文档处理</option><option value="development">研发工程</option><option value="data">数据分析</option><option value="other">其他</option></select></label>
          <label>可见性<select name="visibility" value={draft.visibility} onChange={(event) => updateDraft("visibility", event.target.value)}><option value="private">私有</option><option value="unlisted">链接分享</option><option value="internal">实例内部</option><option value="public">公开社区</option></select></label>
          <label className="wide">详细说明<textarea name="description" rows={5} value={draft.description} onChange={(event) => updateDraft("description", event.target.value)} placeholder="AI 会补充适用场景、执行流程和使用限制。" /></label>
        </div>
      </section>
      {error && <div className="form-error">{error}</div>}
      <div className="form-actions"><Link className="button ghost" to="/app/skills">取消</Link><button className="button primary" disabled={busy || analysisBusy}>{busy ? packageFile ? "正在创建并上传…" : "正在创建…" : packageFile ? "确认并上传" : "仅保存 Skill"}<ArrowRight size={17} /></button></div>
    </form>
  </>;
}

export function ManageSkillPage() {
  const { skillId } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data: skill, setData, loading, error } = useLoad<Skill | null>(`/skills/${skillId}`, null);
  const [message, setMessage] = useState(() => new URLSearchParams(window.location.search).get("upload_error") || "");
  const [endpointSecret, setEndpointSecret] = useState<EndpointCreated | null>(null);
  const [packageFile, setPackageFile] = useState<File | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [visibilityTarget, setVisibilityTarget] = useState<Visibility | null>(null);
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [visibilityError, setVisibilityError] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [networkBusyId, setNetworkBusyId] = useState("");
  const [skillFlowBusyId, setSkillFlowBusyId] = useState("");
  const environmentPending = skill?.versions?.some((v) => ["queued", "building", "probing"].includes(v.environment_preparation?.status || ""));
  useEffect(() => {
    if (!environmentPending) return;
    let disposed = false;
    const timer = window.setInterval(() => {
      void api<Skill>(`/skills/${skillId}`).then((next) => { if (!disposed) setData(next); }).catch(() => {});
    }, 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [environmentPending, skillId, setData]);
  async function retryEnvironment(version: SkillVersion) {
    try {
      const next = await api<SkillVersion>(`/skills/${skillId}/versions/${version.id}/environment/retry`, { method: "POST" });
      setData((current) => current ? { ...current, versions: current.versions?.map((v) => v.id === next.id ? next : v) } : current);
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : "环境重试失败"); }
  }
  if (loading) return <div className="detail-loading" />;
  if (error || !skill) return <EmptyState title="没有找到这个 Skill" description="你可能没有管理权限。" />;
  const currentSkill = skill;
  async function submitVersion(version: SkillVersion) { const updated = await api<SkillVersion>(`/skills/${currentSkill.id}/versions/${version.id}/submit`, { method: "POST" }); setData({ ...currentSkill, versions: currentSkill.versions?.map((item) => item.id === updated.id ? updated : item) }); setMessage("版本已提交审核"); }
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!packageFile) { setMessage("请先选择一个 ZIP 包"); return; }
    const formElement = event.currentTarget;
    const form = new FormData();
    form.set("package", packageFile);
    setUploadBusy(true); setMessage("");
    try {
      const version = await api<SkillVersion>(`/skills/${currentSkill.id}/versions`, { method: "POST", body: form });
      setData({ ...currentSkill, versions: [...(currentSkill.versions || []), version], latest_version: version.version, latest_status: version.status });
      setMessage("版本已上传并通过基础校验");
      setPackageFile(null);
      formElement.reset();
    } catch (reason) { setMessage(skillPackageErrorMessage(reason, "上传失败")); }
    finally { setUploadBusy(false); }
  }
  async function deploy(version: SkillVersion) {
    try {
      const deployed = await api<EndpointCreated>("/endpoints", {
        method: "POST",
        body: JSON.stringify({
          version_id: version.id,
          slug: `${currentSkill.slug}-${version.version.replaceAll(".", "-")}`,
          name: `${currentSkill.name} v${version.version}`,
        }),
      });
      setEndpointSecret(deployed);
      setMessage("Endpoint 已部署。请立即保存 API Key，它不会再次完整显示。");
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "部署失败");
    }
  }
  async function toggleNetworkAccess(version: SkillVersion) {
    if (networkBusyId || skillFlowBusyId) return;
    setNetworkBusyId(version.id); setMessage("");
    try {
      const updated = await api<SkillVersion>(`/admin/skill-versions/${version.id}/network-access`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !version.network_enabled }),
      });
      setData({ ...currentSkill, versions: currentSkill.versions?.map((item) => item.id === updated.id ? updated : item) });
      setMessage(updated.network_enabled ? `v${updated.version} 已允许在沙箱中联网` : `v${updated.version} 已关闭沙箱联网`);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "联网权限修改失败");
    } finally { setNetworkBusyId(""); }
  }
  async function toggleSkillFlow(version: SkillVersion) {
    if (skillFlowBusyId || networkBusyId) return;
    setSkillFlowBusyId(version.id); setMessage("");
    try {
      const updated = await api<SkillVersion>(`/admin/skill-versions/${version.id}/skill-flow`, {
        method: "PATCH", body: JSON.stringify({ enabled: !version.follow_skill_flow }),
      });
      setData({ ...currentSkill, versions: currentSkill.versions?.map((item) => item.id === updated.id ? updated : item) });
      setMessage(updated.follow_skill_flow
        ? `v${updated.version} 已开启沿用 Skill 既定流程；仅对之后创建的单 Skill 任务生效`
        : `v${updated.version} 已恢复默认编排；仅对之后创建的任务生效`);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "流程设置修改失败");
    } finally { setSkillFlowBusyId(""); }
  }
  async function confirmVisibility() {
    if (!visibilityTarget) return;
    setVisibilityBusy(true); setVisibilityError(""); setMessage("");
    try {
      const updated = await api<Skill>(`/skills/${currentSkill.id}/visibility`, { method: "PATCH", body: JSON.stringify({ visibility: visibilityTarget }) });
      setData({ ...currentSkill, ...updated, versions: currentSkill.versions });
      setVisibilityTarget(null);
      setMessage(updated.visibility === "public" ? "已发布到社区，首页现在可以看到这个 Skill。" : "已从社区下架，Skill 已恢复为私有。");
    } catch (reason) {
      setVisibilityError(reason instanceof Error ? reason.message : "可见性修改失败");
    } finally { setVisibilityBusy(false); }
  }
  async function confirmDelete() {
    setDeleteBusy(true); setDeleteError("");
    try {
      await api(`/skills/${currentSkill.id}`, { method: "DELETE" });
      navigate("/app/skills");
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : "删除失败");
      setDeleteBusy(false);
    }
  }
  const canDelete = user?.id === currentSkill.owner_id || user?.role === "super_admin";
  const canManageNetwork = user?.role === "admin" || user?.role === "super_admin";
  const hasPublishedVersion = Boolean(currentSkill.versions?.some((version) => version.status === "published"));
  const isCommunityPublic = currentSkill.visibility === "public";
  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "我的 Skill", to: "/app/skills" }, { label: currentSkill.name }]} />
    <PageTitle eyebrow="SKILL DETAIL" title={skill.name} description={skill.summary} action={<span className={`visibility-pill ${isCommunityPublic ? "public" : ""}`}>{isCommunityPublic ? <CloudUpload size={15} /> : <LockKeyhole size={15} />}{visibilityLabels[skill.visibility]}</span>} />
    <div className="manage-layout">
      <section className="panel">
        <div className="panel-heading"><div><h2>版本</h2><p>平台会根据包内脚本、依赖和权限识别真实运行方式。</p></div></div>
        {skill.versions?.length ? <div className="version-list">{[...skill.versions].reverse().map((version) => {
          const networkLabel = version.network_enabled ? "运行联网已开启" : "沙箱当前断网";
          const canToggleNetwork = version.execution_mode === "sandbox_required" && canManageNetwork;
          return <article key={version.id}>
            <div className="version-summary">
              <strong>v{version.version}</strong>
              <span className="version-kind">{skillTypeLabels[version.skill_type]}</span>
              {version.execution_mode === "sandbox_required" && (canToggleNetwork
                ? <button
                    className={`version-network-indicator ${version.network_enabled ? "enabled" : "disabled"}`}
                    type="button"
                    title={`${networkLabel}，点击${version.network_enabled ? "关闭" : "开启"}`}
                    aria-label={`${networkLabel}，点击${version.network_enabled ? "关闭" : "开启"}`}
                    aria-busy={networkBusyId === version.id}
                    disabled={Boolean(networkBusyId || skillFlowBusyId)}
                    onClick={() => void toggleNetworkAccess(version)}
                  >{version.network_enabled ? <Wifi /> : <WifiOff />}</button>
                : <span className={`version-network-indicator ${version.network_enabled ? "enabled" : "disabled"}`} title={networkLabel} aria-label={networkLabel}>{version.network_enabled ? <Wifi /> : <WifiOff />}</span>)}
            </div>
            <div className="version-actions">
              {version.execution_mode === "sandbox_required" && (canManageNetwork
                ? <button className="button secondary compact" type="button" role="switch"
                    aria-label={`v${version.version} 沿用 Skill 既定流程`}
                    aria-checked={version.follow_skill_flow}
                    aria-busy={skillFlowBusyId === version.id}
                    disabled={Boolean(skillFlowBusyId || networkBusyId)}
                    title="开启后，单独运行此版本时不再强制重复列计划。准备、分支判断和校验照常执行；多个 Skill 仍需编排。仅影响新任务。"
                    onClick={() => void toggleSkillFlow(version)}>
                    沿用 Skill 既定流程：{version.follow_skill_flow ? "开" : "关"}
                  </button>
                : <span className="version-kind">{version.follow_skill_flow ? "沿用 Skill 既定流程" : "默认编排"}</span>)}

              <StatusBadge status={version.status} />
              {(version.status === "ready" || version.status === "rejected") && <button className="button secondary compact" disabled={Boolean(version.environment_preparation && !["legacy", "ready"].includes(version.environment_preparation.status))} onClick={() => submitVersion(version)}>提交审核</button>}
              {version.execution_mode === "instruction_only" && <Link className="button secondary compact" to={`/app/skills/${currentSkill.id}/run?version=${version.id}`}><MessageSquareText size={15} />对话调试</Link>}
              {version.status === "published" && version.runtime_runnable && ["instruction_only", "sandbox_required"].includes(version.execution_mode) && <button className="button secondary compact" onClick={() => deploy(version)}><Zap size={15} />发布为 API</button>}
              <Link className="button primary compact" to={`/app/skills/${currentSkill.id}/workflow?version=${version.id}`}><Play size={15} />用 Agent 运行</Link>
            </div>
            {version.environment_preparation && version.environment_preparation.status !== "legacy" && <p className="review-note" role="status">
              运行环境：{({ queued: "排队准备", building: "准备依赖", probing: "验证能力", ready: "已就绪", failed: "准备失败", revoked: "已停用" } as Record<string, string>)[version.environment_preparation.status] || version.environment_preparation.status}
              {version.environment_preparation.message && ` · ${version.environment_preparation.message}`}
              {Boolean(version.environment_preparation.analysis?.declared_capabilities?.length) && <><br />明确声明：{version.environment_preparation.analysis?.declared_capabilities?.join('、')}</>}
              {Boolean(version.environment_preparation.analysis?.inferred_capabilities?.length) && <><br />平台识别：{version.environment_preparation.analysis?.inferred_capabilities?.join('、')}</>}
              {version.environment_preparation.python_packages?.length
                ? <><br />已安装 Python 包：{version.environment_preparation.python_packages.map(({ name, version }) => `${name} ${version}`).join('、')}</>
                : Boolean(version.environment_preparation.analysis?.python_requirements?.length) && <><br />本版本 Python 依赖：{version.environment_preparation.analysis?.python_requirements?.join('、')}</>}
              {Boolean(version.environment_preparation.analysis?.unresolved_imports?.length) && <><br />待确认模块：{version.environment_preparation.analysis?.unresolved_imports?.join('、')}（未自动安装，可能是本地模块或暂未支持的依赖）</>}
              {Boolean(version.environment_preparation.analysis?.unsupported_capabilities?.length) && <><br />暂不支持：{version.environment_preparation.analysis?.unsupported_capabilities?.join('、')}</>}
              {version.environment_preparation.status === "failed" && <button type="button" className="button secondary compact" onClick={() => void retryEnvironment(version)}>重试准备</button>}
            </p>}
            {version.runtime_block_reason && <p className="runtime-warning"><AlertTriangle />{version.runtime_block_reason}</p>}{version.review_note && <p className="review-note">审核意见：{version.review_note}</p>}
          </article>;
        })}</div> : <EmptyState title="还没有版本" description="上传一个符合规范的 ZIP 包开始。" />}
      </section>
      <aside className="panel upload-panel">
        <section className={`community-publish-card ${isCommunityPublic ? "published" : ""}`}><div className="community-publish-icon">{isCommunityPublic ? <Check /> : <CloudUpload />}</div><div><span className="eyebrow">COMMUNITY</span><h2>{isCommunityPublic ? "已在社区展示" : "发布到社区"}</h2><p>{isCommunityPublic ? "首页访客可以发现、查看并下载已审核版本。" : hasPublishedVersion ? "这个 Skill 已有审核通过的版本，可以立即公开展示。" : "版本审核通过后，才可以安全地发布到公开社区。"}</p></div><button className={`button full ${isCommunityPublic ? "secondary" : "primary"}`} type="button" disabled={visibilityBusy || (!isCommunityPublic && !hasPublishedVersion)} onClick={() => { setVisibilityError(""); setVisibilityTarget(isCommunityPublic ? "private" : "public"); }}>{isCommunityPublic ? <LockKeyhole size={15} /> : <CloudUpload size={15} />}{isCommunityPublic ? "从社区下架" : hasPublishedVersion ? "发布到社区" : "等待版本审核"}</button></section>
        {endpointSecret && <div className="secret-reveal"><span className="eyebrow">仅显示一次</span><h3>{endpointSecret.name}</h3><p>调用地址 <code>{endpointInvokePath(endpointSecret)}</code></p><div><code>{endpointSecret.api_key}</code><button type="button" title="复制 API Key" onClick={() => navigator.clipboard.writeText(endpointSecret.api_key)}><Copy size={16} /></button></div></div>}
        <h2>上传新版本</h2><p>标准包由平台递增版本；SkillGo 扩展包使用声明的语义化版本。</p><form onSubmit={upload}><SkillPackagePicker compact required file={packageFile} busy={uploadBusy} onChange={(file) => { setPackageFile(file); setMessage(""); }} /><button className="button primary full" type="submit" disabled={!packageFile || uploadBusy}>{uploadBusy ? "正在上传并校验…" : packageFile ? "上传并校验" : "请先选择 ZIP"}</button></form>{message && <div className="inline-message" aria-live="polite">{message}</div>}{canDelete && <div className="danger-zone"><h3>删除 Skill</h3><p>同时移除版本包、执行任务、Endpoint 和运行记录。</p><button className="button danger full" type="button" onClick={() => setDeleteOpen(true)}><Trash2 size={16} />删除这个 Skill</button></div>}
      </aside>
    </div>
    {visibilityTarget && <div className="modal-backdrop" role="presentation"><section className={`confirm-dialog community-visibility-dialog ${visibilityTarget === "public" ? "publish" : "unpublish"}`} role="alertdialog" aria-modal="true" aria-labelledby="community-visibility-title"><span className="confirm-icon">{visibilityTarget === "public" ? <CloudUpload /> : <LockKeyhole />}</span><h2 id="community-visibility-title">{visibilityTarget === "public" ? "确认发布到社区？" : "确认从社区下架？"}</h2><p>{visibilityTarget === "public" ? "公开后，所有访客都可以在首页发现这个 Skill，并查看和下载已经审核通过的版本。未发布版本仍然不会公开。" : "下架后，首页和社区详情将立即隐藏；现有版本、任务和 API 不会被删除。"}</p>{visibilityError && <div className="form-error" aria-live="polite">{visibilityError}</div>}<div><button className="button ghost" type="button" disabled={visibilityBusy} onClick={() => { setVisibilityTarget(null); setVisibilityError(""); }}>取消</button><button className={`button ${visibilityTarget === "public" ? "primary" : "danger"}`} type="button" disabled={visibilityBusy} onClick={() => void confirmVisibility()}>{visibilityTarget === "public" ? <CloudUpload size={16} /> : <LockKeyhole size={16} />}{visibilityBusy ? "正在更新…" : visibilityTarget === "public" ? "确认公开" : "确认下架"}</button></div></section></div>}
    {deleteOpen && <div className="modal-backdrop" role="presentation"><section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-skill-title"><span className="confirm-icon"><AlertTriangle /></span><h2 id="delete-skill-title">确认删除“{currentSkill.name}”？</h2><p>这个操作无法撤销。所有版本包、已部署 API Endpoint 和历史运行记录都会一起删除。</p>{deleteError && <div className="form-error" aria-live="polite">{deleteError}</div>}<div><button className="button ghost" type="button" disabled={deleteBusy} onClick={() => { setDeleteOpen(false); setDeleteError(""); }}>取消</button><button className="button danger" type="button" disabled={deleteBusy} onClick={confirmDelete}><Trash2 size={16} />{deleteBusy ? "正在删除…" : "确认永久删除"}</button></div></section></div>}
  </>;
}
