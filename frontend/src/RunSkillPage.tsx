import {
  ArrowLeft, Check, Clock3, Download, FileText, MessageSquareText, Paperclip, PencilLine, Plus,
  RotateCw, Save, SendHorizontal, Sparkles, Trash2, X,
} from "lucide-react";
import { FormEvent, useEffect, useRef, useState, type ChangeEvent } from "react";
import { api, apiBlob } from "./api";
import { Breadcrumbs, EmptyState, PageTitle } from "./components";
import { Link, useParams } from "./router";
import type {
  AvailableModels, Conversation, ConversationDetail, ConversationMessage, Skill, SkillRun,
  WorkspaceFile,
} from "./types";
import { useLoad } from "./useLoad";
import { formatPackageSize } from "./skillDisplay";

function chatMessageText(content: Record<string, unknown>) {
  const preferredKeys = ["message", "answer", "result", "summary", "content", "text", "joke"];
  for (const key of preferredKeys) {
    const value = content[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  const textValues = Object.values(content).filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
  if (textValues.length === 1) return textValues[0];
  return JSON.stringify(content, null, 2);
}

function transientChatMessage(role: "user" | "assistant", text: string): ConversationMessage {
  return {
    id: `local-${role}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    run_id: null,
    role,
    content: { message: text },
    created_at: new Date().toISOString(),
  };
}

export function RunSkillPage() {
  const { skillId } = useParams();
  const { data: skill, loading } = useLoad<Skill | null>(`/skills/${skillId}`, null);
  const { data: conversations, setData: setConversations } = useLoad<Conversation[]>(`/conversations?skill_id=${encodeURIComponent(skillId || "")}`, []);
  const { data: availableModels } = useLoad<AvailableModels>("/models/available", { configured: false, models: [], default_model: null, vision_configured: false, default_vision_model: null, ocr_configured: false, default_ocr_model: null });
  const requestedVersion = new URLSearchParams(window.location.search).get("version");
  const requestedConversation = new URLSearchParams(window.location.search).get("conversation");
  const requestedPrompt = new URLSearchParams(window.location.search).get("prompt") || "";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [selectedConversationId, setSelectedConversationId] = useState("");
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messageText, setMessageText] = useState(requestedPrompt);
  const [selectedModelName, setSelectedModelName] = useState("");
  const [pendingMessage, setPendingMessage] = useState("");
  const [contextBusy, setContextBusy] = useState(false);
  const [contextMessage, setContextMessage] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFile[]>([]);
  const [fileBusy, setFileBusy] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!skill || selectedVersionId) return;
    const available = (skill.versions || []).filter((version) => version.execution_mode === "instruction_only");
    const initial = available.find((version) => version.id === requestedVersion) || available[available.length - 1];
    if (!initial) return;
    setSelectedVersionId(initial.id);
  }, [requestedVersion, selectedVersionId, skill]);

  useEffect(() => {
    if (!selectedVersionId || selectedConversationId) return;
    const latest = conversations.find((item) => item.id === requestedConversation && item.skill_version_id === selectedVersionId)
      || conversations.find((item) => item.skill_version_id === selectedVersionId);
    if (latest) setSelectedConversationId(latest.id);
  }, [conversations, requestedConversation, selectedConversationId, selectedVersionId]);

  useEffect(() => {
    if (!selectedModelName && availableModels.default_model) setSelectedModelName(availableModels.default_model);
  }, [availableModels.default_model, selectedModelName]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedConversationId) {
      setMessages([]);
      setMessagesLoading(false);
      return;
    }
    setMessagesLoading(true);
    api<ConversationDetail>(`/conversations/${selectedConversationId}`)
      .then((detail) => { if (!cancelled) setMessages(detail.messages); })
      .catch((reason: Error) => { if (!cancelled) setContextMessage(reason.message); })
      .finally(() => { if (!cancelled) setMessagesLoading(false); });
    return () => { cancelled = true; };
  }, [selectedConversationId]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedConversationId) {
      setWorkspaceFiles([]);
      return;
    }
    api<WorkspaceFile[]>(`/conversations/${selectedConversationId}/files`)
      .then((files) => { if (!cancelled) setWorkspaceFiles(files); })
      .catch((reason: Error) => { if (!cancelled) setContextMessage(reason.message); });
    return () => { cancelled = true; };
  }, [selectedConversationId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [busy, messages, pendingMessage]);

  if (loading) return <div className="detail-loading" />;
  if (!skill) return <EmptyState title="没有找到这个 Skill" description="你可能没有运行权限。" />;
  const versions = (skill.versions || []).filter((version) => version.execution_mode === "instruction_only");
  const selectedVersion = versions.find((version) => version.id === selectedVersionId) || versions[versions.length - 1];
  if (!selectedVersion) return <EmptyState title="这个 Skill 不能使用对话调试" description="它需要任务运行器、平台工具或 Linux 沙箱。" action={<Link className="button primary" to={`/app/skills/${skill.id}/workflow`}>查看任务运行条件</Link>} />;
  const versionConversations = conversations
    .filter((item) => item.skill_version_id === selectedVersion.id)
    .sort((left, right) => new Date(right.updated_at).getTime() - new Date(left.updated_at).getTime());
  const selectedConversation = versionConversations.find((item) => item.id === selectedConversationId) || null;

  function changeVersion(versionId: string) {
    const version = versions.find((item) => item.id === versionId);
    if (!version) return;
    setSelectedVersionId(version.id);
    setSelectedConversationId("");
    setMessages([]); setWorkspaceFiles([]); setMessageText(""); setPendingMessage("");
    setRenaming(false); setRenameDraft("");
    setError(""); setContextMessage("");
  }

  async function createConversation(): Promise<Conversation | null> {
    setContextBusy(true); setContextMessage("");
    try {
      const created = await api<Conversation>("/conversations", { method: "POST", body: JSON.stringify({ version_id: selectedVersion.id }) });
      setConversations((current) => [created, ...current]);
      setSelectedConversationId(created.id);
      setMessages([]); setWorkspaceFiles([]); setError(""); setRenaming(false);
      setContextMessage("新会话已创建");
      return created;
    } catch (reason) {
      setContextMessage(reason instanceof Error ? reason.message : "创建会话失败");
      return null;
    }
    finally { setContextBusy(false); }
  }

  function beginRename() {
    if (!selectedConversation) return;
    setRenameDraft(selectedConversation.title);
    setRenaming(true);
    setContextMessage("");
  }

  async function renameConversation() {
    if (!selectedConversation) return;
    const title = renameDraft.trim();
    if (!title) { setContextMessage("会话名称不能为空"); return; }
    if (title === selectedConversation.title) { setRenaming(false); return; }
    setContextBusy(true); setContextMessage("");
    try {
      const updated = await api<Conversation>(`/conversations/${selectedConversation.id}`, { method: "PATCH", body: JSON.stringify({ title }) });
      setConversations((current) => current.map((item) => item.id === updated.id ? updated : item));
      setRenaming(false); setRenameDraft("");
      setContextMessage(`已重命名为“${updated.title}”`);
    } catch (reason) { setContextMessage(reason instanceof Error ? reason.message : "重命名失败"); }
    finally { setContextBusy(false); }
  }

  async function clearConversation() {
    if (!selectedConversation || !window.confirm("确定清空这个会话的全部上下文吗？历史 Run 记录仍会保留。")) return;
    setContextBusy(true); setContextMessage("");
    try {
      await api(`/conversations/${selectedConversation.id}/messages`, { method: "DELETE" });
      setConversations((current) => current.map((item) => item.id === selectedConversation.id ? { ...item, message_count: 0 } : item));
      setMessages([]); setError("");
      setContextMessage("上下文已清空，下一次运行将从空白开始");
    } catch (reason) { setContextMessage(reason instanceof Error ? reason.message : "清空失败"); }
    finally { setContextBusy(false); }
  }

  async function deleteConversation() {
    if (!selectedConversation || !window.confirm(`确定删除会话“${selectedConversation.title}”吗？历史 Run 记录仍会保留。`)) return;
    setContextBusy(true); setContextMessage("");
    try {
      await api(`/conversations/${selectedConversation.id}`, { method: "DELETE" });
      setConversations((current) => current.filter((item) => item.id !== selectedConversation.id));
      setSelectedConversationId("");
      setMessages([]); setWorkspaceFiles([]); setError("");
      setRenaming(false); setRenameDraft("");
      setContextMessage("会话已删除");
    } catch (reason) { setContextMessage(reason instanceof Error ? reason.message : "删除会话失败"); }
    finally { setContextBusy(false); }
  }

  async function uploadWorkspaceFile(event: ChangeEvent<HTMLInputElement>) {
    const selectedFile = event.target.files?.[0];
    event.target.value = "";
    if (!selectedFile || busy || fileBusy || contextBusy) return;
    setFileBusy(true); setContextMessage(""); setError("");
    try {
      const activeConversation = selectedConversation || await createConversation();
      if (!activeConversation) throw new Error("无法创建文件工作区");
      const body = new FormData();
      body.append("file", selectedFile);
      const uploaded = await api<WorkspaceFile>(`/conversations/${activeConversation.id}/files`, { method: "POST", body });
      setWorkspaceFiles((current) => [...current, uploaded]);
      setContextMessage(uploaded.readable ? `已上传 ${uploaded.filename}，Skill 可以读取其内容` : `已上传 ${uploaded.filename}；该格式仅支持保存和下载`);
    } catch (reason) { setContextMessage(reason instanceof Error ? reason.message : "文件上传失败"); }
    finally { setFileBusy(false); }
  }

  async function downloadWorkspaceFile(file: WorkspaceFile) {
    try {
      const blob = await apiBlob(`/conversations/${file.conversation_id}/files/${file.id}/download`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = file.filename; anchor.click();
      URL.revokeObjectURL(url);
    } catch (reason) { setContextMessage(reason instanceof Error ? reason.message : "文件下载失败"); }
  }

  async function deleteWorkspaceFile(file: WorkspaceFile) {
    if (!window.confirm(`确定删除文件“${file.filename}”吗？`)) return;
    setFileBusy(true); setContextMessage("");
    try {
      await api(`/conversations/${file.conversation_id}/files/${file.id}`, { method: "DELETE" });
      setWorkspaceFiles((current) => current.filter((item) => item.id !== file.id));
      setContextMessage(`已删除 ${file.filename}`);
    } catch (reason) { setContextMessage(reason instanceof Error ? reason.message : "文件删除失败"); }
    finally { setFileBusy(false); }
  }

  async function saveMessageAsArtifact(message: ConversationMessage) {
    if (!selectedConversation || !skill) return;
    const content = chatMessageText(message.content);
    setFileBusy(true); setContextMessage("");
    try {
      const artifact = await api<WorkspaceFile>(`/conversations/${selectedConversation.id}/artifacts`, { method: "POST", body: JSON.stringify({ filename: `${skill.slug}-result-${Date.now()}.txt`, content }) });
      setWorkspaceFiles((current) => [...current, artifact]);
      setContextMessage(`已保存产物 ${artifact.filename}`);
    } catch (reason) { setContextMessage(reason instanceof Error ? reason.message : "保存产物失败"); }
    finally { setFileBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = messageText.trim();
    if (!text || busy || contextBusy || fileBusy || messagesLoading) return;
    setBusy(true); setError(""); setContextMessage("");
    setPendingMessage(text); setMessageText("");
    try {
      const activeConversation = selectedConversation || await createConversation();
      if (!activeConversation) throw new Error("无法创建会话，请稍后重试");
      const run = await api<SkillRun>("/runs", { method: "POST", body: JSON.stringify({ version_id: selectedVersion.id, conversation_id: activeConversation.id, message: text, model_name: selectedModelName || undefined }) });
      if (run.status === "succeeded" && run.output) {
        setConversations((current) => current.map((item) => item.id === activeConversation.id ? { ...item, message_count: item.message_count + 2, is_running: false, updated_at: new Date().toISOString() } : item));
        try {
          const detail = await api<ConversationDetail>(`/conversations/${activeConversation.id}`);
          setMessages(detail.messages);
        } catch {
          setMessages((current) => [...current, transientChatMessage("user", text), { ...transientChatMessage("assistant", chatMessageText(run.output || {})), run_id: run.id }]);
        }
      } else {
        const failure = run.error_message || "这次运行没有成功，请稍后重试。";
        setMessages((current) => [...current, transientChatMessage("user", text), transientChatMessage("assistant", failure)]);
        setError(failure);
      }
    } catch (reason) {
      const failure = reason instanceof Error ? reason.message : "发送失败";
      setMessages((current) => [...current, transientChatMessage("user", text), transientChatMessage("assistant", failure)]);
      setError(failure);
    } finally { setPendingMessage(""); setBusy(false); }
  }
  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "我的 Skill", to: "/app/skills" }, { label: skill.name, to: `/app/skills/${skill.id}` }, { label: "对话调试" }]} />
    <PageTitle eyebrow="INSTRUCTION DEBUG" title={`${skill.name} · 对话调试`} description="仅用于调试纯指令 Skill。需要脚本、工具或正式产物时，请使用“运行任务”。" action={<Link className="button ghost" to={`/app/skills/${skill.id}`}><ArrowLeft size={16} />返回 Skill 详情</Link>} />
    <div className="agent-console">
      <aside className="agent-conversations">
        <div className="agent-conversations-head"><div><span className="eyebrow">CONVERSATIONS</span><strong>会话</strong></div><button type="button" aria-label="新建会话" title="新建会话" disabled={busy || contextBusy || fileBusy} onClick={() => void createConversation()}><Plus /></button></div>
        <label className="agent-version">Skill 版本<select value={selectedVersion.id} disabled={busy || contextBusy || fileBusy} onChange={(event) => changeVersion(event.target.value)}>{[...versions].reverse().map((version) => <option key={version.id} value={version.id}>v{version.version}</option>)}</select></label>
        <div className="agent-conversation-list">
          {versionConversations.length ? versionConversations.map((conversation) => <button type="button" disabled={busy || contextBusy || fileBusy} className={conversation.id === selectedConversationId ? "active" : ""} key={conversation.id} onClick={() => { setSelectedConversationId(conversation.id); setRenaming(false); setRenameDraft(""); setContextMessage(""); setError(""); }}><MessageSquareText /><span><strong>{conversation.title}</strong><small>{conversation.message_count ? `${Math.floor(conversation.message_count / 2)} 轮对话` : "新会话"}</small></span></button>) : <p className="agent-no-conversations">还没有会话。直接在右侧发送消息即可开始。</p>}
        </div>
        <div className="agent-context-note"><i /><span>不同用户的会话和历史互相隔离</span></div>
      </aside>

      <section className="agent-chat">
        <header className="agent-chat-head">
          <div className="agent-identity"><span><Sparkles /></span><div>{renaming && selectedConversation ? <div className="agent-rename"><input aria-label="编辑会话名称" value={renameDraft} maxLength={160} autoFocus disabled={contextBusy} onChange={(event) => setRenameDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void renameConversation(); } if (event.key === "Escape") { setRenaming(false); setRenameDraft(""); } }} /><button type="button" title="保存" onClick={renameConversation}><Check /></button><button type="button" title="取消" onClick={() => { setRenaming(false); setRenameDraft(""); }}><X /></button></div> : <><strong>{selectedConversation?.title || "新对话"}</strong><small>{skill.name} · v{selectedVersion.version} · 最多携带最近 10 轮上下文</small></>}</div></div>
          {selectedConversation && !renaming && <div className="agent-chat-actions"><button type="button" title="重命名" aria-label="重命名会话" disabled={busy || contextBusy || fileBusy} onClick={beginRename}><PencilLine /></button><button type="button" title="清空消息" aria-label="清空消息" disabled={busy || contextBusy || fileBusy || messagesLoading || !selectedConversation.message_count} onClick={clearConversation}><RotateCw /></button><button className="danger" type="button" title="删除会话" aria-label="删除会话" disabled={busy || contextBusy || fileBusy} onClick={deleteConversation}><Trash2 /></button></div>}
        </header>

        <div className="agent-messages" aria-live="polite">
          {messagesLoading ? <div className="agent-messages-loading"><i /><i /><i /></div> : !messages.length && !pendingMessage ? <div className="agent-chat-empty"><span><Sparkles /></span><h2>开始与 {skill.name} 对话</h2><p>像使用普通 Agent 一样描述你的需求，不需要填写 JSON。</p><button type="button" onClick={() => setMessageText("先介绍一下你能帮我完成什么任务")}>先介绍一下你能做什么</button></div> : messages.map((message) => <article className={`agent-message ${message.role === "assistant" ? "assistant" : "user"}`} key={message.id}><span className="agent-message-avatar">{message.role === "assistant" ? <Sparkles /> : "你"}</span><div><div className="agent-message-bubble">{chatMessageText(message.content)}</div><div className="agent-message-meta"><time>{new Date(message.created_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</time>{message.role === "assistant" && selectedConversation && <button type="button" disabled={fileBusy || busy || contextBusy} onClick={() => void saveMessageAsArtifact(message)}><Save />保存为文件</button>}</div></div></article>)}
          {pendingMessage && <article className="agent-message user pending"><span className="agent-message-avatar">你</span><div><div className="agent-message-bubble">{pendingMessage}</div><time>刚刚</time></div></article>}
          {busy && <article className="agent-message assistant thinking"><span className="agent-message-avatar"><Sparkles /></span><div><div className="agent-message-bubble"><i /><i /><i /></div><time>Skill 正在处理</time></div></article>}
          <div ref={messagesEndRef} />
        </div>

        {workspaceFiles.length > 0 && <div className="agent-files"><span><Paperclip />当前会话文件</span>{workspaceFiles.map((file) => <article key={file.id}><FileText /><span><strong title={file.filename}>{file.filename}</strong><small>{file.purged_at ? "已超过 15 天保留期" : `${formatPackageSize(file.size_bytes)} · ${file.source === "generated" ? "Skill 产物" : file.readable ? "可供 Skill 读取" : "仅存储"}`}</small></span><button type="button" title={file.purged_at ? "文件已到期" : "下载"} aria-label={`下载 ${file.filename}`} disabled={Boolean(file.purged_at)} onClick={() => void downloadWorkspaceFile(file)}>{file.purged_at ? <Clock3 /> : <Download />}</button><button className="danger" type="button" title="删除" aria-label={`删除 ${file.filename}`} disabled={fileBusy || busy || contextBusy} onClick={() => void deleteWorkspaceFile(file)}><X /></button></article>)}</div>}
        {contextMessage && <div className="agent-context-message" aria-live="polite">{contextMessage}</div>}
        <form className="agent-composer" onSubmit={submit}>
          <label className="agent-model-picker"><span>对话模型</span><select aria-label="选择对话模型" value={selectedModelName} disabled={busy || contextBusy || !availableModels.configured} onChange={(event) => setSelectedModelName(event.target.value)}>{availableModels.models.map((modelName) => <option key={modelName} value={modelName}>{modelName}</option>)}</select></label>
          <textarea aria-label="给 Skill 发送消息" rows={3} maxLength={20000} value={messageText} disabled={busy || contextBusy || selectedConversation?.is_running} onChange={(event) => { setMessageText(event.target.value); setError(""); }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder={`给 ${skill.name} 发送消息…`} />
          <div><button className="agent-attach" type="button" title="上传会话文件" aria-label="上传会话文件" disabled={busy || fileBusy || contextBusy} onClick={() => fileInputRef.current?.click()}>{fileBusy ? <RotateCw className="spin-icon" /> : <Paperclip />}</button><input ref={fileInputRef} type="file" hidden onChange={uploadWorkspaceFile} accept=".txt,.md,.csv,.json,.yaml,.yml,.log,.html,.htm,.xml,.docx,.xlsx,.pdf,.png,.jpg,.jpeg" /><span className="agent-composer-hint">附件保留 15 天，请及时保存</span>{error && <small>{error}</small>}<button type="submit" aria-label="发送消息" disabled={!messageText.trim() || busy || contextBusy || fileBusy || messagesLoading || selectedConversation?.is_running}><SendHorizontal /></button></div>
        </form>
      </section>
    </div>
  </>;
}
