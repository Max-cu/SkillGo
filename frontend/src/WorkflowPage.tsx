import { ArtifactPreview } from "./ArtifactPreview";
import { AgentInsights } from "./AgentInsights";
import { applyProgress, useJobProgress, liveStatuses as activeStatuses } from "./useJobProgress";
import { WorkflowQuestion } from "./WorkflowQuestion";
import {
  AlertTriangle, Check, Clock3, Code2, Download, FileCheck2, FileText, MessageSquareText, Paperclip,
  Plus, RotateCw, SendHorizontal, Sparkles, Trash2, X, Zap,
} from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";
import { api, apiBlob } from "./api";
import { Breadcrumbs, EmptyState } from "./components";
import { Link, useParams } from "./router";
import type { AvailableModels, Skill, WorkflowArtifact, WorkflowJob } from "./types";
import { useLoad } from "./useLoad";
import { formatPackageSize } from "./skillDisplay";
import { workflowStatusLabels } from "./jobProgress";

const executionModeLabels: Record<string, string> = {
  instruction_only: "纯指令",
  platform_tools: "平台工具",
  sandbox_required: "沙箱任务",
};

function workflowJobSkills(job: WorkflowJob) {
  return job.selected_skills?.length
    ? job.selected_skills
    : [{ skill_id: job.skill_id, skill_version_id: job.skill_version_id, skill_name: job.skill_name, version: job.version, position: 1 }];
}

export function WorkflowPage() {
  const { skillId } = useParams();
  const { data: skill, loading } = useLoad<Skill | null>(`/skills/${skillId}`, null);
  const { data: jobs, setData: setJobs, loading: jobsLoading } = useLoad<WorkflowJob[]>(`/jobs?skill_id=${encodeURIComponent(skillId || "")}`, []);
  const { data: availableModels } = useLoad<AvailableModels>("/models/available", { configured: false, models: [], default_model: null, vision_configured: false, default_vision_model: null, ocr_configured: false, default_ocr_model: null });
  const query = new URLSearchParams(window.location.search);
  const requestedVersion = query.get("version");
  const requestedJob = query.get("job");
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [selectedJobId, setSelectedJobId] = useState("");
  const [creatingNewTask, setCreatingNewTask] = useState(false);
  const [messageText, setMessageText] = useState(query.get("prompt") || "");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [selectedModelName, setSelectedModelName] = useState("");
  const [ocrEnabled, setOcrEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<WorkflowJob | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesPanelRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!skill || selectedVersionId) return;
    const versions = skill.versions || [];
    const initial = versions.find((item) => item.id === requestedVersion)
      || [...versions].reverse().find((item) => item.runtime_runnable)
      || versions[versions.length - 1];
    if (initial) setSelectedVersionId(initial.id);
  }, [requestedVersion, selectedVersionId, skill]);

  const initialJob = useRef(requestedJob);
  useEffect(() => {
    if (creatingNewTask || selectedJobId || jobsLoading || !selectedVersionId) return;
    const id = initialJob.current;
    const initial = jobs.find(item => id ? item.id === id : item.skill_version_id === selectedVersionId);
    if (initial) {
      initialJob.current = null;
      setSelectedVersionId(initial.skill_version_id);
      setSelectedJobId(initial.id);
      return;
    }
    if (!id) return;
    const controller = new AbortController();
    api<WorkflowJob>("/jobs/" + encodeURIComponent(id), { signal: controller.signal }).then(job => {
      if (controller.signal.aborted) return;
      if (job.skill_id !== skillId) throw new Error("任务与当前 Skill 不匹配");
      initialJob.current = null;
      setJobs(current => [job, ...current.filter(item => item.id !== id)]);
      setSelectedVersionId(job.skill_version_id);
      setSelectedJobId(job.id);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "任务加载失败");
    });
    return () => controller.abort();
  }, [creatingNewTask, jobs, jobsLoading, selectedJobId, selectedVersionId, setJobs, skillId]);

  useEffect(() => {
    if (!selectedModelName && availableModels.default_model) setSelectedModelName(availableModels.default_model);
  }, [availableModels.default_model, selectedModelName]);

  const selectedJob = jobs.find((item) => item.id === selectedJobId) || null;
  const jobActive = !!selectedJob && activeStatuses.has(selectedJob.status);
  const offline = useJobProgress(selectedJob ? [selectedJob] : [], update => {
    setJobs(current => current.map(item => item.id === update.id ? applyProgress(item, update) : item));
  });

  useEffect(() => {
    messagesPanelRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [selectedJob?.id]);

  useEffect(() => {
    if (jobActive) messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [jobActive, selectedJob?.events?.length]);

  if (loading) return <div className="detail-loading" />;
  if (!skill) return <EmptyState title="没有找到这个 Skill" description="你可能没有运行权限。" />;
  const versions = skill.versions || [];
  const selectedVersion = versions.find((item) => item.id === selectedVersionId) || versions[versions.length - 1];
  if (!selectedVersion) return <EmptyState title="暂无可运行版本" description="请先上传并校验一个 Skill 版本。" />;
  const versionJobs = jobs.filter((item) => item.skill_version_id === selectedVersion.id);

  function changeVersion(versionId: string) {
    initialJob.current = null;
    setSelectedVersionId(versionId);
    setCreatingNewTask(false);
    setSelectedJobId(jobs.find((item) => item.skill_version_id === versionId)?.id || "");
    setAttachment(null); setMessageText(""); setOcrEnabled(false); setError("");
  }

  function startNewTask() {
    if (busy || jobActive) return;
    initialJob.current = null;
    setCreatingNewTask(true);
    setSelectedJobId("");
    setMessageText("");
    setAttachment(null);
    setOcrEnabled(false);
    setError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
    window.requestAnimationFrame(() => messageInputRef.current?.focus());
  }

  async function submitAgent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const instruction = messageText.trim() || "请根据上传文件完整执行这个 Skill，并生成最终结果。";
    if ((!messageText.trim() && !attachment) || busy || jobActive || !selectedVersion.runtime_runnable) return;
    setBusy(true); setError("");
    const body = new FormData();
    body.set("version_id", selectedVersion.id);
    body.set("instruction", instruction);
    if (selectedModelName) body.set("model_name", selectedModelName);
    if (ocrEnabled) body.set("ocr_enabled", "true");
    if (attachment) body.set("file", attachment);
    try {
      const job = await api<WorkflowJob>("/jobs", { method: "POST", body });
      setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)]);
      setCreatingNewTask(false);
      setSelectedJobId(job.id);
      setMessageText(""); setAttachment(null); setOcrEnabled(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "任务启动失败");
    } finally { setBusy(false); }
  }

  async function cancelJob() {
    if (!selectedJob || !jobActive) return;
    try {
      await api(`/jobs/${selectedJob.id}/cancel`, { method: "POST" });
      const updated = await api<WorkflowJob>(`/jobs/${selectedJob.id}`);
      setJobs((current) => current.map((item) => item.id === updated.id ? updated : item));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "取消任务失败"); }
  }

  async function downloadArtifact(job: WorkflowJob, artifact: WorkflowArtifact) {
    try {
      const blob = await apiBlob(`/jobs/${job.id}/artifacts/${artifact.id}/download`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = artifact.filename; anchor.click();
      URL.revokeObjectURL(url);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "产物下载失败"); }
  }

  async function confirmDeleteJob() {
    if (!deleteTarget || deleteBusy) return;
    setDeleteBusy(true); setDeleteError("");
    try {
      await api(`/jobs/${deleteTarget.id}`, { method: "DELETE" });
      const remaining = jobs.filter((item) => item.id !== deleteTarget.id);
      setJobs(remaining);
      if (selectedJobId === deleteTarget.id) {
        const next = remaining.find((item) => item.skill_version_id === selectedVersion.id);
        setSelectedJobId(next?.id || "");
        setCreatingNewTask(!next);
      }
      setDeleteTarget(null);
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : "任务删除失败");
    } finally {
      setDeleteBusy(false);
    }
  }

  function eventIcon(type: string, status: string) {
    if (status === "failed" || status === "blocked") return <AlertTriangle />;
    if (status === "running" || status === "queued") return <RotateCw className={status === "running" ? "spin-icon" : ""} />;
    if (type === "tool") return <Code2 />;
    if (type === "artifact" || type === "input") return <FileText />;
    return <Check />;
  }

  const jobEvents = selectedJob?.events || [];
  const toolEvents = jobEvents.filter((item) => item.event_type === "tool");
  const latestToolEvent = toolEvents[toolEvents.length - 1];
  const latestTurn = Math.max(0, ...jobEvents.map((item) => typeof item.data?.turn === "number" ? item.data.turn : 0));
  const toolOperationCount = Math.max(toolEvents.length, 0, ...toolEvents.map((item) => typeof item.data?.operation === "number" ? item.data.operation : 0));
  const recoveryCount = toolEvents.filter((item) => item.status === "failed").length;
  const milestoneEvents = jobEvents.filter((item) => item.event_type === "input" || (item.event_type === "status" && (item.title.includes("队列") || item.title.includes("独立沙箱") || item.title.includes("挂载")))).slice(0, 4);
  const finalEvent = [...jobEvents].reverse().find((item) => item.event_type === "result");
  const runSummaryTitle = jobActive
    ? latestTurn > 0 ? `正在执行第 ${latestTurn} 轮` : "正在准备执行"
    : selectedJob?.status === "succeeded" ? "Skill 执行完成" : "Skill 执行已停止";
  const runSummaryDetail = jobActive
    ? `${toolOperationCount > 0 ? `已完成 ${toolOperationCount} 次工具调用` : "正在等待首个工具操作"}${recoveryCount > 0 ? ` · 已自动修正 ${recoveryCount} 次` : ""}${latestToolEvent ? ` · 当前：${latestToolEvent.title}` : ""}`
    : `${latestTurn > 0 ? `共 ${latestTurn} 轮` : "运行已结束"}${toolOperationCount > 0 ? ` · ${toolOperationCount} 次工具调用` : ""}${recoveryCount > 0 ? ` · 自动修正 ${recoveryCount} 次` : ""}`;
  const runSummaryStatus = jobActive ? "running" : selectedJob?.status === "succeeded" ? "succeeded" : "failed";
  const visibleInputFiles = selectedJob?.input_files.filter((file) => !(selectedJob.trigger === "chat_message" && file.filename === "task-request.txt")) || [];
  const selectedJobSkills = selectedJob ? workflowJobSkills(selectedJob) : [];
  const multiSkillJob = selectedJobSkills.length > 1;

  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "我的 Skill", to: "/app/skills" }, { label: skill.name, to: `/app/skills/${skill.id}` }, { label: "Agent 任务" }]} />
    <div className="workflow-agent-console">
      <aside className="workflow-agent-history">
        <div className="agent-conversations-head"><div><span className="eyebrow">TASKS</span><strong>任务记录</strong></div><button type="button" aria-label="新建任务" title="新建任务" disabled={busy || jobActive} onClick={startNewTask}><Plus /></button></div>
        <label className="agent-version">Skill 版本<select value={selectedVersion.id} disabled={busy || jobActive} onChange={(event) => changeVersion(event.target.value)}>{[...versions].reverse().map((version) => <option key={version.id} value={version.id}>v{version.version} · {executionModeLabels[version.execution_mode] || version.execution_mode}</option>)}</select></label>
        <div className="workflow-agent-task-list">{versionJobs.length ? versionJobs.map((job) => {
          const terminal = ["succeeded", "failed", "cancelled", "blocked"].includes(job.status);
          return <div className={`workflow-agent-task-row ${job.id === selectedJobId ? "active" : ""}`} key={job.id}><button type="button" className="workflow-agent-task-select" onClick={() => { setCreatingNewTask(false); setSelectedJobId(job.id); setError(""); }}><MessageSquareText /><span><strong>{job.instruction.slice(0, 34) || job.input_files[0]?.filename || "Skill 任务"}</strong><small>{new Date(job.created_at).toLocaleString("zh-CN")} · {workflowStatusLabels[job.status]}</small></span><i className={job.status} /></button><button className="workflow-agent-task-delete" type="button" title={terminal ? "删除任务记录" : "请先停止运行中的任务"} aria-label={`删除任务：${job.instruction.slice(0, 34) || "Skill 任务"}`} disabled={!terminal} onClick={() => { setDeleteError(""); setDeleteTarget(job); }}><Trash2 /></button></div>;
        }) : <p>还没有任务。直接在右侧描述需求并添加附件。</p>}</div>
        <div className="agent-context-note"><i /><span>每次任务都在独立沙箱和独立文件工作区中运行</span></div>
      </aside>

      <section className="workflow-agent-chat">
        <header className="agent-chat-head"><div className="agent-identity"><span><Sparkles /></span><div><strong>{multiSkillJob ? `${selectedJobSkills.length} 个 Skill 协作` : skill.name}</strong><small>{multiSkillJob ? selectedJobSkills.map((item) => item.skill_name).join(" + ") : `v${selectedVersion.version}`} · {selectedJob?.model_name || selectedModelName || "默认模型"}</small></div></div><div className="workflow-agent-head-actions">{selectedJob && <span className={`workflow-status ${selectedJob.status}`}>{workflowStatusLabels[selectedJob.status]}</span>}{selectedJob && !jobActive && <button className="button secondary compact" type="button" onClick={startNewTask}><Plus size={14} />新建任务</button>}{jobActive && <button className="button ghost compact" type="button" onClick={() => void cancelJob()}>停止任务</button>}<Link className="button ghost compact" to={`/app/skills/${skill.id}`}>Skill 详情</Link></div></header>

        <div className="workflow-agent-messages" aria-live="polite" ref={messagesPanelRef}>
          {!selectedJob ? <div className="agent-chat-empty"><span><Sparkles /></span><h2>让 {skill.name} 开始工作</h2><p>像和 Agent 对话一样描述需求，可在发送前直接添加附件。</p></div> : <>
            <article className="agent-message user workflow-user-message"><span className="agent-message-avatar">你</span><div><div className="agent-message-bubble">{selectedJobSkills.length > 0 && <div className="workflow-message-skills">{selectedJobSkills.map((item) => <span key={item.skill_version_id}><Zap />{item.skill_name}</span>)}</div>}{selectedJob.instruction || "请协调执行所选 Skill"}{visibleInputFiles.length > 0 && <div className="workflow-message-files">{visibleInputFiles.map((file) => <span key={file.id}><Paperclip />{file.filename}<small>{formatPackageSize(file.size_bytes)}</small></span>)}</div>}</div><time>{new Date(selectedJob.created_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</time></div></article>

            <article className="agent-message assistant workflow-assistant-message"><span className="agent-message-avatar"><Sparkles /></span><div className="workflow-assistant-content">
              <div className="workflow-agent-run-card">
                <header><span className={jobActive ? "live" : selectedJob.status}><i />{jobActive ? multiSkillJob ? "多个 Skill 正在协作" : "Skill 正在工作" : workflowStatusLabels[selectedJob.status]}</span><small>任务 {selectedJob.id.slice(0, 8)}</small></header>
                <div className="workflow-event-stream">
                  {milestoneEvents.length ? milestoneEvents.map((item) => { const displayStatus = ["running", "queued"].includes(item.status) && jobEvents.some((event) => event.sequence > item.sequence) ? "succeeded" : item.status; return <article className={`${item.event_type} ${displayStatus}`} key={item.id}><span>{eventIcon(item.event_type, displayStatus)}</span><div><strong>{item.title}</strong>{item.detail && <p>{item.detail}</p>}<time>{new Date(item.created_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time></div></article>; }) : selectedJob.steps.slice(0, 2).map((step) => <article className={`status ${step.status}`} key={step.id}><span>{eventIcon("status", step.status)}</span><div><strong>{step.name}</strong><p>{step.detail || "等待执行"}</p></div></article>)}
                  <article className={`summary ${runSummaryStatus}`}><span>{eventIcon("status", runSummaryStatus)}</span><div><strong>{runSummaryTitle}</strong><p>{runSummaryDetail}</p>{selectedJob.updated_at && <time>{new Date(selectedJob.updated_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>}</div></article>
                </div>
                {jobActive && <div className="workflow-agent-thinking"><i /><i /><i /><span>只展示关键进度，完整工具日志可在下方展开</span></div>}
                <WorkflowQuestion job={selectedJob} onAnswered={(updated) => setJobs((current) => current.map((item) => item.id === updated.id ? updated : item))} />
                {selectedJob.error_message && <div className="workflow-agent-error"><AlertTriangle /><div><strong>任务未完成 · {selectedJob.error_code || "TASK_FAILED"}</strong><p>已保留完整诊断信息，请展开“技术详情”查看。</p></div></div>}
                {offline && <p role="status">进度连接中断，正在重试…</p>}
                <AgentInsights key={selectedJob.id} events={selectedJob.events} />
                <details className="workflow-run-details">
                  <summary>技术详情 · {latestTurn || 0} 轮 / {toolOperationCount} 次工具调用{recoveryCount > 0 ? ` / ${recoveryCount} 次自动修正` : ""}</summary>
                  <div className="workflow-run-detail-body">
                    <section className="workflow-step-summary"><h4>任务阶段</h4>{selectedJob.steps.map((step) => <p key={step.id}><span className={step.status}>{step.status === "succeeded" ? <Check /> : step.status === "running" ? <RotateCw /> : <i />}</span><strong>{step.name}</strong><small>{step.detail || "等待前序步骤"}</small></p>)}</section>
                    {jobEvents.length > 0 && <section className="workflow-technical-log"><h4>完整事件日志</h4><div>{jobEvents.map((item) => { const diagnostic = typeof item.data?.diagnostic === "string" ? item.data.diagnostic : item.status === "failed" ? item.detail : ""; return <article className={item.status} key={`detail-${item.id}`}><header><strong>{item.title}</strong><time>{new Date(item.created_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time></header>{item.detail && (!diagnostic || item.detail !== diagnostic) && <p>{item.detail}</p>}{diagnostic && <pre>{diagnostic}</pre>}</article>; })}</div></section>}
                    {selectedJob.error_message && <section className="workflow-job-diagnostic"><h4>{selectedJob.error_code || "TASK_FAILED"}</h4><pre>{selectedJob.error_message}</pre></section>}
                  </div>
                </details>
              </div>
              {finalEvent && <div className="workflow-final-answer"><strong>已完成</strong><p>{finalEvent.detail}</p></div>}
              {selectedJob.artifacts.length > 0 && <div className="workflow-agent-artifacts"><span>生成的文件</span>{selectedJob.artifacts.map((artifact) => <button type="button" key={artifact.id} disabled={Boolean(artifact.purged_at)} onClick={() => void downloadArtifact(selectedJob, artifact)}><FileCheck2 /><span><strong>{artifact.filename}</strong><small>{artifact.purged_at ? "已超过 15 天保留期" : `${formatPackageSize(artifact.size_bytes)} · ${artifact.verified ? "已校验" : "校验中"}`}</small></span>{artifact.purged_at ? <Clock3 /> : <Download />}</button>)}</div>}
              <ArtifactPreview job={selectedJob} />
            </div></article>
          </>}
          <div ref={messagesEndRef} />
        </div>

        {attachment && <div className="workflow-pending-file"><FileText /><span><strong>{attachment.name}</strong><small>{formatPackageSize(attachment.size)}</small></span><button type="button" aria-label="移除附件" onClick={() => { setAttachment(null); if (fileInputRef.current) fileInputRef.current.value = ""; }}><X /></button></div>}
        {error && <div className="agent-context-message workflow-agent-error-message">{error}</div>}
        {!selectedVersion.runtime_runnable && <div className="agent-context-message workflow-agent-error-message">{selectedVersion.runtime_block_reason || "当前运行环境不可用"}</div>}
        <form className="agent-composer workflow-agent-composer" onSubmit={submitAgent}>
          <label className="agent-model-picker"><span>运行模型</span><select aria-label="选择运行模型" value={selectedModelName} disabled={busy || jobActive || !availableModels.configured} onChange={(event) => setSelectedModelName(event.target.value)}>{availableModels.models.map((modelName) => <option key={modelName} value={modelName}>{modelName}</option>)}</select></label>
          <label className={`agent-ocr-toggle workflow${ocrEnabled ? " active" : ""}`} title={availableModels.ocr_configured ? "同时使用 OCR 提取图片文字，再由视觉模型理解" : "请先在平台设置中配置 OCR 模型"}><input type="checkbox" checked={ocrEnabled} disabled={busy || jobActive || !availableModels.ocr_configured} onChange={(event) => setOcrEnabled(event.target.checked)} /><span className="agent-ocr-switch" aria-hidden="true"><i /></span><span className="agent-ocr-label">OCR 识别</span></label>
          <textarea ref={messageInputRef} aria-label="给 SkillGo Agent 发送消息" rows={3} maxLength={20000} value={messageText} disabled={busy || jobActive || !selectedVersion.runtime_runnable} onChange={(event) => { setMessageText(event.target.value); setError(""); }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder={jobActive ? "当前任务正在独立沙箱中运行…" : `告诉 ${skill.name} 你想完成什么…`} />
          <div><button className="agent-attach" type="button" title="添加附件" aria-label="添加附件" disabled={busy || jobActive || !selectedVersion.runtime_runnable} onClick={() => fileInputRef.current?.click()}><Paperclip /></button><input ref={fileInputRef} type="file" hidden accept=".txt,.md,.csv,.json,.yaml,.yml,.log,.html,.htm,.xml,.docx,.xlsx,.pdf,.png,.jpg,.jpeg,.webp" onChange={(event) => { const file = event.target.files?.[0] || null; if (file && file.size > 1024 ** 3) { event.target.value = ""; setAttachment(null); setError("附件不能超过 1 GiB"); return; } setAttachment(file); if (file && file.name.toLocaleLowerCase().endsWith(".pdf") && availableModels.ocr_configured) setOcrEnabled(true); setError(""); }} /><span className="agent-composer-hint">支持 TXT、DOCX、XLSX、PDF、图片等文件 · 最大 1 GiB</span><button type="submit" aria-label="发送并开始任务" disabled={(!messageText.trim() && !attachment) || busy || jobActive || !selectedVersion.runtime_runnable}>{busy ? <RotateCw className="spin-icon" /> : <SendHorizontal />}</button></div>
        </form>
      </section>
    </div>
    {deleteTarget && <div className="modal-backdrop" role="presentation"><section className="confirm-dialog workflow-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-workflow-job-title"><span className="confirm-icon"><Trash2 /></span><h2 id="delete-workflow-job-title">删除这条任务记录？</h2><p>任务“{deleteTarget.instruction.slice(0, 60) || deleteTarget.input_files[0]?.filename || "Skill 任务"}”的输入文件、运行事件和生成产物会一起永久删除。API 客户端之后也无法再查询这条任务。</p>{deleteError && <div className="form-error" role="alert">{deleteError}</div>}<div><button className="button ghost" type="button" disabled={deleteBusy} onClick={() => { setDeleteTarget(null); setDeleteError(""); }}>取消</button><button className="button danger" type="button" disabled={deleteBusy} onClick={() => void confirmDeleteJob()}><Trash2 size={16} />{deleteBusy ? "正在删除…" : "确认删除"}</button></div></section></div>}
  </>;
}
