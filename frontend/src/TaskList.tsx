import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Search, RefreshCw, FileCheck2 } from "lucide-react";
import { Link } from "wouter";
import { api } from "./api";
import type { WorkflowJob, WorkflowJobStatus } from "./types";
import "./TaskList.css";

const groups = { all: "全部", active: "进行中", attention: "需处理", succeeded: "已完成", cancelled: "已取消" };
type Group = keyof typeof groups;
type Item = Pick<WorkflowJob, "id" | "skill_id" | "skill_version_id" | "skill_name" | "version" |
  "status" | "created_at" | "instruction"> & { artifact_count: number; skill_count: number };
type Page = { counts: Record<Group, number>; items: Item[] };
const limit = 20;

export function TaskList({ labels }: { labels: Record<WorkflowJobStatus, string> }) {
  const [group, choose] = useState<Group>("all");
  const [q, search] = useState("");
  const [page, jump] = useState(0);
  const [result, show] = useState<{ key: string; data: Page }>();
  const [error, warn] = useState(false);
  const [revision, retry] = useState(0);
  const key = new URLSearchParams({ group, q: q.trim(), offset: String(page * limit), limit: String(limit) }).toString();
  const data = result?.key === key ? result.data : undefined;
  const total = data?.counts[group] || 0;
  useEffect(() => {
    const controller = new AbortController();
    let timer = 0;
    let pending = false;
    warn(false);
    async function load() {
      if (document.hidden || controller.signal.aborted || pending) return;
      pending = true;
      try {
        const next = await api<Page>("/jobs/overview?" + key, { signal: controller.signal });
        if (controller.signal.aborted) return;
        warn(false);
        if (!next.items.length && page > 0) jump(0);
        else show({ key, data: next });
        if (next.counts.active) timer = window.setTimeout(load, 6000);
      } catch {
        if (controller.signal.aborted) return;
        warn(true);
        timer = window.setTimeout(load, 15000);
      } finally { pending = false; }
    }
    function visible() {
      window.clearTimeout(timer);
      if (!document.hidden) void load();
    }
    timer = window.setTimeout(load, 240);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [key, page, revision]);
  return <section aria-label="Skill 任务" className="sg-tasks">
    <div className="sg-tasks-search">
      <label><Search size={17} /><input type="search" aria-label="搜索任务" maxLength={120}
        placeholder="搜索任务、文件名、Skill 或任务 ID" value={q} onChange={e => { search(e.target.value); jump(0); }} /></label>
      <button aria-label="刷新任务" type="button" onClick={() => retry(r => r + 1)}><RefreshCw size={16} /></button>
    </div>
    <div className="sg-tasks-filters">{(Object.keys(groups) as Group[]).map(g =>
      <button key={g} type="button" aria-pressed={group === g} onClick={() => { choose(g); jump(0); }}>
        {groups[g]} <b>{data?.counts[g] ?? "–"}</b>
      </button>)}</div>
    {error && <p role="alert">任务暂时无法刷新，稍后会自动重试。</p>}
    {!data && !error && <p role="status">正在读取任务…</p>}
    {data?.items.map(job =>
      <Link key={job.id} className="sg-tasks-row" to={"/app/skills/" + job.skill_id + "/workflow?version=" + job.skill_version_id + "&job=" + job.id}>
        <div><strong>{job.instruction || job.skill_name}</strong><small>{job.skill_name} v{job.version}
          {job.skill_count > 1 && " 等 " + job.skill_count + " 个 Skill"} · {job.id.slice(0, 8)}</small></div>
        <span className={"workflow-status " + job.status}>{labels[job.status]}</span>
        <span>{job.artifact_count > 0 && <><FileCheck2 size={14} /> {job.artifact_count} 个文件</>}</span>
        <time dateTime={job.created_at}>{new Date(job.created_at).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })}</time>
        <ChevronRight size={17} />
      </Link>)}
    {data && !data.items.length && <p>{q || group !== "all" ? "没有匹配的任务，试试其他关键词或状态。" : "在工作台发起 Skill 任务后，可在这里追踪进度。"}</p>}
    {data && total > limit && <footer>
      <span>共 {total} 项 · 第 {page + 1} / {Math.ceil(total / limit)} 页</span>
      <button type="button" disabled={!page} aria-label="上一页" onClick={() => jump(page - 1)}><ChevronLeft size={16} /></button>
      <button type="button" disabled={(page + 1) * limit >= total} aria-label="下一页" onClick={() => jump(page + 1)}><ChevronRight size={16} /></button>
    </footer>}
  </section>;
}
