import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, X } from "lucide-react";
import { api } from "./api";
import type { WorkflowJob } from "./types";
import "./artifact-preview.css";

export function ArtifactPreview({ job }: { job: WorkflowJob }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [current, setCurrent] = useState<{ title: string; url: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const files = job.artifacts.filter(file => !file.purged_at && /\.html?$/i.test(file.filename));
  if (!files.length) return null;

  async function open(id: string, title: string) {
    setLoading(true);
    setError("");
    try {
      const link = await api<{ preview_url: string }>(`/jobs/${job.id}/artifacts/${id}/preview-url`, { method: "POST" });
      const base = new URL(import.meta.env.VITE_API_BASE || "/api/v1", window.location.href);
      if (!dialog.current) return;
      setCurrent({ title, url: new URL(link.preview_url, base).href });
      dialog.current.showModal();
    } catch (err) {
      setError(err instanceof Error ? err.message : "预览失败，请重新打开");
    } finally {
      setLoading(false);
    }
  }

  return <div className="html-previews">
    {files.map(file => <button type="button" key={file.id} disabled={loading}
      onClick={() => void open(file.id, file.filename)}><Eye size={16} />预览 {file.filename}</button>)}
    {error && <span role="alert">{error}</span>}
    {createPortal(<dialog ref={dialog} className="html-report" aria-label="HTML 预览" onClose={() => setCurrent(null)}>
      <header><strong>{current?.title}</strong>
        <button type="button" aria-label="关闭预览" onClick={() => dialog.current?.close()}><X size={20} /></button>
      </header>
      {current && <iframe title={current.title} sandbox="" referrerPolicy="no-referrer" src={current.url} />}
      <footer>静态预览已禁用脚本和外部资源。链接失效时请关闭后重新打开。</footer>
    </dialog>, document.body)}
  </div>;
}
