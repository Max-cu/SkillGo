import {
  AlertTriangle, Check, FileText, MessageSquareText, PencilLine, Plus, RotateCw, Save, ShieldCheck,
  Sparkles, Trash2, Workflow, X, Zap,
} from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./api";
import { Breadcrumbs, EmptyState } from "./components";
import type { ModelConnectionItem, ModelConnectionList, ModelConnectionTestResult } from "./types";
import { useLoad } from "./useLoad";

export function ModelSettingsPage() {
  const emptyCatalog: ModelConnectionList = { configured: false, default_model: null, default_vision_model: null, default_ocr_model: null, items: [] };
  const { data: catalog, setData: setCatalog, loading } = useLoad<ModelConnectionList>("/super-admin/models", emptyCatalog);
  const [editingModel, setEditingModel] = useState<ModelConnectionItem | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [modelName, setModelName] = useState("");
  const [apiFormat, setApiFormat] = useState<"openai" | "mineru">("openai");
  const [apiKey, setApiKey] = useState("");
  const [timeoutSeconds, setTimeoutSeconds] = useState(120);
  const [temperature, setTemperature] = useState(0.2);
  const [jsonMode, setJsonMode] = useState(true);
  const [nativeTools, setNativeTools] = useState(true);
  const [agentOptions, setAgentOptions] = useState({ adapter: "compatible" as "compatible" | "openai_reasoning", reasoning_effort: null as string | null, context_tokens: 64000, max_output_tokens: 16000 });
  const [tlsVerify, setTlsVerify] = useState(true);
  const [capabilities, setCapabilities] = useState<Array<"chat" | "vision" | "ocr">>(["chat"]);
  const [isDefault, setIsDefault] = useState(false);
  const [isDefaultVision, setIsDefaultVision] = useState(false);
  const [isDefaultOcr, setIsDefaultOcr] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [busyAction, setBusyAction] = useState<"save" | "test" | "">("");
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"success" | "error" | "">("");
  const [editorOpen, setEditorOpen] = useState(false);


  function resetEditor(item: ModelConnectionItem | null = null) {
    setEditingModel(item);
    setModelName(item?.model_name || "");
    setBaseUrl(item?.base_url || "");
    setApiFormat(item?.api_format || "openai");
    setApiKey("");
    setTimeoutSeconds(item?.timeout_seconds ?? 120);
    setTemperature(item?.temperature ?? 0.2);
    setJsonMode(item?.json_mode ?? true);
    setNativeTools(item?.native_tools ?? true);
    setAgentOptions(item?.agent_options ?? { adapter: "compatible", reasoning_effort: null, context_tokens: 64000, max_output_tokens: 16000 });
    setTlsVerify(item?.tls_verify ?? true);
    setCapabilities(item?.capabilities?.length ? item.capabilities : ["chat"]);
    setIsDefault(item?.is_default ?? catalog.items.length === 0);
    setIsDefaultVision(item?.is_default_vision ?? false);
    setIsDefaultOcr(item?.is_default_ocr ?? false);
    setEnabled(item?.enabled ?? true);
    setMessage(""); setMessageTone("");
    setEditorOpen(true);
  }

  function closeEditor() {
    if (busyAction) return;
    setEditorOpen(false);
    setEditingModel(null);
    setMessage(""); setMessageTone("");
  }

  useEffect(() => {
    if (!editorOpen) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyAction) closeEditor();
    };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [busyAction, editorOpen]);

  function payload() {
    return {
      base_url: baseUrl.trim(),
      api_format: apiFormat,
      api_key: apiKey.trim() || null,
      clear_api_key: false,
      model_name: modelName.trim(),
      models: [modelName.trim()],
      default_model: modelName.trim(),
      timeout_seconds: timeoutSeconds,
      temperature,
      json_mode: jsonMode,
      native_tools: nativeTools,
      agent_options: agentOptions,
      tls_verify: tlsVerify,
      capabilities,
      is_default: isDefault,
      is_default_vision: isDefaultVision,
      is_default_ocr: isDefaultOcr,
      enabled,
      model_id: editingModel?.id || null,
    };
  }

  function toggleCapability(capability: "chat" | "vision" | "ocr", checked: boolean) {
    setCapabilities((current) => checked
      ? [...current.filter((item) => item !== capability), capability]
      : current.filter((item) => item !== capability));
    if (!checked && capability === "chat") setIsDefault(false);
    if (!checked && capability === "vision") setIsDefaultVision(false);
    if (!checked && capability === "ocr") setIsDefaultOcr(false);
  }

  function changeApiFormat(next: "openai" | "mineru") {
    setApiFormat(next);
    if (next === "mineru") {
      setCapabilities(["ocr"]);
      setNativeTools(false);
      setJsonMode(false);
      setIsDefault(false);
      setIsDefaultVision(false);
      setIsDefaultOcr(true);
      if (!modelName.trim()) setModelName("MinerU OCR");
    }
  }

  async function testConnection(item?: ModelConnectionItem) {
    setBusyAction("test"); setMessage("");
    try {
      const candidate = item ? { base_url: item.base_url, api_format: item.api_format, api_key: null, clear_api_key: false, models: [item.model_name], default_model: item.model_name, timeout_seconds: item.timeout_seconds, temperature: item.temperature, json_mode: item.json_mode, native_tools: item.native_tools, tls_verify: item.tls_verify, capabilities: item.capabilities, agent_options: item.agent_options, model_id: item.id } : payload();
      const result = await api<ModelConnectionTestResult>("/super-admin/model/test", { method: "POST", body: JSON.stringify(candidate) });
      setMessageTone("success");
      setMessage(`连接正常，${result.model_name} 响应耗时 ${result.latency_ms} ms`);
    } catch (reason) { setMessageTone("error"); setMessage(reason instanceof Error ? reason.message : "模型连接测试失败"); }
    finally { setBusyAction(""); }
  }

  async function saveConfig(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusyAction("save"); setMessage(""); setMessageTone("");
    try {
      const path = editingModel ? `/super-admin/models/${editingModel.id}` : "/super-admin/models";
      const updated = await api<ModelConnectionItem>(path, { method: editingModel ? "PUT" : "POST", body: JSON.stringify(payload()) });
      const items = (editingModel ? catalog.items.map((item) => item.id === updated.id ? updated : item) : [...catalog.items, updated]).map((item) => item.id === updated.id ? item : ({ ...item, is_default: isDefault ? false : item.is_default, is_default_vision: isDefaultVision ? false : item.is_default_vision, is_default_ocr: isDefaultOcr ? false : item.is_default_ocr }));
      setCatalog({ configured: items.some((item) => item.enabled && item.capabilities.includes("chat")), default_model: items.find((item) => item.is_default)?.model_name || null, default_vision_model: items.find((item) => item.is_default_vision)?.model_name || null, default_ocr_model: items.find((item) => item.is_default_ocr)?.model_name || null, items });
      setMessageTone("success");
      setMessage(editingModel ? "模型配置已更新。" : "模型已新增并可以在对话和 Skill 任务中选择。");
      setEditingModel(null); setApiKey(""); setEditorOpen(false);
    } catch (reason) { setMessageTone("error"); setMessage(reason instanceof Error ? reason.message : "模型配置保存失败"); }
    finally { setBusyAction(""); }
  }

  async function makeDefault(item: ModelConnectionItem, capability: "chat" | "vision" | "ocr" = "chat") {
    setBusyAction("save"); setMessage(""); setMessageTone("");
    try {
      const path = capability === "chat" ? `/super-admin/models/${item.id}/default` : `/super-admin/models/${item.id}/default/${capability}`;
      const updated = await api<ModelConnectionItem>(path, { method: "POST" });
      const flag = capability === "chat" ? "is_default" : capability === "vision" ? "is_default_vision" : "is_default_ocr";
      const items = catalog.items.map((current) => ({ ...current, [flag]: current.id === updated.id }));
      setCatalog({ ...catalog, configured: items.some((current) => current.enabled && current.capabilities.includes("chat")), default_model: capability === "chat" ? updated.model_name : catalog.default_model, default_vision_model: capability === "vision" ? updated.model_name : catalog.default_vision_model, default_ocr_model: capability === "ocr" ? updated.model_name : catalog.default_ocr_model, items });
      setMessageTone("success"); setMessage(`${updated.model_name} 已设为默认${capability === "chat" ? "对话" : capability === "vision" ? "视觉" : " OCR"}模型。`);
    } catch (reason) { setMessageTone("error"); setMessage(reason instanceof Error ? reason.message : "设置默认模型失败"); }
    finally { setBusyAction(""); }
  }

  async function removeModel(item: ModelConnectionItem) {
    if (!window.confirm(`确认删除模型“${item.model_name}”？`)) return;
    setBusyAction("save"); setMessage("");
    try {
      await api<void>(`/super-admin/models/${item.id}`, { method: "DELETE" });
      const items = catalog.items.filter((current) => current.id !== item.id);
      setCatalog({ configured: items.some((current) => current.enabled && current.capabilities.includes("chat")), default_model: items.find((current) => current.is_default)?.model_name || null, default_vision_model: items.find((current) => current.is_default_vision)?.model_name || null, default_ocr_model: items.find((current) => current.is_default_ocr)?.model_name || null, items });
      if (editingModel?.id === item.id) { setEditorOpen(false); setEditingModel(null); }
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : "删除模型失败"); }
    finally { setBusyAction(""); }
  }

  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "平台设置" }]} />
    <div className="workspace-section-head"><div><h1>平台模型</h1><p>统一管理对话、视觉理解与 OCR 识别能力 · {catalog.items.length} 个连接</p></div><button className="button primary compact" type="button" onClick={() => resetEditor(null)}><Plus />新增模型</button></div>
    {!loading && <section className="model-role-grid">
      {([{"key":"chat","title":"默认对话模型","description":"负责工作台回答与 Skill 推理","value":catalog.default_model},{"key":"vision","title":"默认视觉模型","description":"默认理解用户上传的图片","value":catalog.default_vision_model},{"key":"ocr","title":"默认 OCR 模型","description":"用户开启 OCR 识别时提取文字","value":catalog.default_ocr_model}] as const).map((role) => {
        const candidates = catalog.items.filter((item) => item.enabled && item.capabilities.includes(role.key));
        return <article key={role.key}><header><span>{role.key === "chat" ? <MessageSquareText /> : role.key === "vision" ? <Sparkles /> : <FileText />}</span><div><strong>{role.title}</strong><small>{role.description}</small></div></header><select aria-label={role.title} value={role.value || ""} disabled={!candidates.length || Boolean(busyAction)} onChange={(event) => { const item = candidates.find((candidate) => candidate.model_name === event.target.value); if (item) void makeDefault(item, role.key); }}><option value="">{candidates.length ? "选择默认模型" : "尚未配置"}</option>{candidates.map((item) => <option key={item.id} value={item.model_name}>{item.model_name}</option>)}</select></article>;
      })}
    </section>}
    {loading ? <div className="detail-loading compact" /> : catalog.items.length ? <section className="model-compact-list">{catalog.items.map((item) => <article key={item.id}>
      <div className="model-compact-identity"><span><Workflow /></span><div><strong>{item.model_name}</strong><small>{item.base_url}</small><div className="model-capability-tags"><i>{item.api_format === "mineru" ? "MinerU" : "OpenAI 兼容"}</i>{item.capabilities.map((capability) => <i key={capability}>{capability === "chat" ? "对话" : capability === "vision" ? "视觉" : "OCR"}</i>)}{item.is_default && <em>默认对话</em>}{item.is_default_vision && <em>默认视觉</em>}{item.is_default_ocr && <em>默认 OCR</em>}</div></div></div>
      <b className={item.enabled ? "available" : "disabled"}>{item.enabled ? "可用" : "停用"}</b>
      <div className="model-row-actions"><button type="button" onClick={() => void testConnection(item)}><Zap />测试</button><button type="button" onClick={() => resetEditor(item)}><PencilLine />编辑</button><button className="danger" type="button" onClick={() => void removeModel(item)}><Trash2 />删除</button></div>
    </article>)}</section> : <EmptyState icon={AlertTriangle} title="还没有模型" description="新增模型连接后，即可用于对话、Skill 任务和 API 调用。" action={<button className="button primary" type="button" onClick={() => resetEditor(null)}>新增模型</button>} />}

    {message && !editorOpen && <div className={`model-runtime-message ${messageTone}`} aria-live="polite">{messageTone === "success" ? <Check /> : <AlertTriangle />}<span>{message}</span></div>}

    {editorOpen && createPortal(<div className="model-editor-layer">
      <button className="model-editor-backdrop" type="button" aria-label="关闭模型配置" onClick={closeEditor} />
      <aside className="model-editor-drawer" role="dialog" aria-modal="true" aria-label={editingModel ? `编辑模型 ${editingModel.model_name}` : "新增模型"}>
        <header className="model-editor-drawer-head"><div><span className="eyebrow">{editingModel ? "EDIT MODEL" : "ADD MODEL"}</span><strong>{editingModel ? `编辑 ${editingModel.model_name}` : "新增模型"}</strong><small>独立配置连接地址、密钥和运行参数</small></div><button className="model-editor-close" type="button" aria-label="关闭配置编辑器" onClick={closeEditor}><X /></button></header>
        <div className="model-editor-drawer-body">
          <form className="model-settings-panel" onSubmit={saveConfig}>
            <div className="model-settings-intro"><h2>连接与能力</h2><p>只有具备对话能力的模型会出现在工作台模型选择器中；视觉和 OCR 由平台按附件处理方式自动调用。</p></div>
            <div className="model-settings-form">
              <label>接口类型<select value={apiFormat} onChange={(event) => changeApiFormat(event.target.value as "openai" | "mineru")}><option value="openai">OpenAI 兼容接口</option><option value="mineru">MinerU 文件解析</option></select><small>{apiFormat === "mineru" ? "调用 MinerU /file_parse，仅用于 OCR。" : "调用 Chat Completions，支持对话、视觉或 OCR。"}</small></label>
              <label>{apiFormat === "mineru" ? "连接名称" : "模型名称"}<input autoFocus required value={modelName} placeholder={apiFormat === "mineru" ? "例如 MinerU OCR" : "例如 private-model"} onChange={(event) => setModelName(event.target.value)} /><small>{apiFormat === "mineru" ? "用于平台展示和审计，不会作为 model 参数发送。" : "需要与模型服务实际支持的 model 参数一致。"}</small></label>
              <label className="model-field-wide">Base URL<input type="url" required value={baseUrl} placeholder={apiFormat === "mineru" ? "http://10.2.98.237:8511" : "https://api.example.com/v1"} onChange={(event) => setBaseUrl(event.target.value)} /><small>{apiFormat === "mineru" ? "可填写服务根地址或完整 /file_parse 地址。" : "可填写服务根地址或完整 /chat/completions 地址。"}</small></label>
              <label className="model-field-wide">API Key<input type="password" value={apiKey} autoComplete="new-password" placeholder={editingModel?.api_key_configured ? "已保存；留空保持不变" : "输入该模型的服务密钥"} onChange={(event) => setApiKey(event.target.value)} /><small>仅保存在服务端，页面不会回显原文。</small></label>
              {capabilities.includes("chat") && <>
                <label>推理参数适配<select value={agentOptions.adapter} onChange={(event) => setAgentOptions({ ...agentOptions, adapter: event.target.value as "compatible" | "openai_reasoning" })}><option value="compatible">通用兼容接口</option><option value="openai_reasoning">OpenAI 推理模型</option></select></label>
                <label>推理强度<select value={agentOptions.reasoning_effort || ""} onChange={(event) => setAgentOptions({ ...agentOptions, reasoning_effort: event.target.value || null })}><option value="">服务默认</option>{["low", "medium", "high", "xhigh", "max"].map((value) => <option key={value}>{value}</option>)}</select><small>仅为支持此参数的模型设置；启用后不发送 Temperature。</small></label>
                <label>上下文总窗口（tokens）<input type="number" min={16000} max={1100000} value={agentOptions.context_tokens} onChange={(event) => setAgentOptions({ ...agentOptions, context_tokens: Number(event.target.value) })} /><small>填写接口支持的输入和输出总量。</small></label>
                <label>单轮输出上限（tokens）<input type="number" min={1000} max={128000} value={agentOptions.max_output_tokens} onChange={(event) => setAgentOptions({ ...agentOptions, max_output_tokens: Number(event.target.value) })} /><small>{agentOptions.context_tokens - agentOptions.max_output_tokens >= 8000 ?
                  "预留后，每轮输入可用 " + (agentOptions.context_tokens - agentOptions.max_output_tokens).toLocaleString("zh-CN") + " tokens。实际输出按需生成。" :
                  "请为输入至少保留 8,000 tokens。"}</small></label>
              </>}
              <label>超时时间（秒，0=不限）<input type="number" min={0} max={3600} value={timeoutSeconds} onChange={(event) => setTimeoutSeconds(Number(event.target.value))} /><small>0 表示不设单轮总预算，仅受首响应/流停滞检测约束。</small></label>
              {apiFormat === "openai" && <label>Temperature<input type="number" min={0} max={2} step={0.1} value={temperature} onChange={(event) => setTemperature(Number(event.target.value))} /></label>}
            </div>
            <section className="model-capability-editor"><header><strong>模型能力</strong><small>{apiFormat === "mineru" ? "MinerU 固定用于 OCR" : "至少选择一种能力"}</small></header><div>
              <label className={capabilities.includes("chat") ? "active" : ""}><input type="checkbox" checked={capabilities.includes("chat")} disabled={apiFormat === "mineru"} onChange={(event) => toggleCapability("chat", event.target.checked)} /><span><b>对话</b><small>回答、推理和 Skill 调度</small></span></label>
              <label className={capabilities.includes("vision") ? "active" : ""}><input type="checkbox" checked={capabilities.includes("vision")} disabled={apiFormat === "mineru"} onChange={(event) => toggleCapability("vision", event.target.checked)} /><span><b>视觉</b><small>理解图片、图表和界面</small></span></label>
              <label className={capabilities.includes("ocr") ? "active" : ""}><input type="checkbox" checked={capabilities.includes("ocr")} disabled={apiFormat === "mineru"} onChange={(event) => toggleCapability("ocr", event.target.checked)} /><span><b>OCR</b><small>提取图片中的准确文字</small></span></label>
            </div></section>
            <div className="model-option-row">
              <label><input type="checkbox" checked={nativeTools} disabled={!capabilities.includes("chat")} onChange={(event) => setNativeTools(event.target.checked)} /><span>支持工具调用</span></label>
              {capabilities.includes("chat") && <label><input type="checkbox" checked={isDefault} onChange={(event) => setIsDefault(event.target.checked)} /><span>默认对话模型</span></label>}
              {capabilities.includes("vision") && <label><input type="checkbox" checked={isDefaultVision} onChange={(event) => setIsDefaultVision(event.target.checked)} /><span>默认视觉模型</span></label>}
              {capabilities.includes("ocr") && <label><input type="checkbox" checked={isDefaultOcr} onChange={(event) => setIsDefaultOcr(event.target.checked)} /><span>默认 OCR 模型</span></label>}
            </div>
            {message && <div className={`model-runtime-message model-editor-message ${messageTone}`} aria-live="polite">{messageTone === "success" ? <Check /> : <AlertTriangle />}<span>{message}</span></div>}
            <div className="model-settings-actions"><span>{editingModel ? "保存后只更新当前模型" : "保存后加入现有模型列表"}</span><div><button className="button secondary" type="button" disabled={Boolean(busyAction) || !baseUrl || !modelName || !capabilities.length} onClick={() => void testConnection()}>{busyAction === "test" ? <RotateCw className="spin-icon" /> : <Zap />}测试连接</button><button className="button primary" type="submit" disabled={Boolean(busyAction) || !baseUrl || !modelName || !capabilities.length}>{busyAction === "save" ? <RotateCw className="spin-icon" /> : <Save />}{editingModel ? "保存修改" : "新增模型"}</button></div></div>
          </form>
          <aside className="model-edit-guide"><p><ShieldCheck />API Key 只在服务端保存；点击“测试连接”可在保存前确认配置是否可用。</p></aside>
        </div>
      </aside>
    </div>, document.body)}
  </>;
}
