import { TaskList } from "./TaskList";
import { ChevronDown, Plus, Zap } from "lucide-react";
import { Breadcrumbs, EmptyState, PageTitle } from "./components";
import { Link } from "./router";
import type { RunStatus, SkillRun } from "./types";
import { useLoad } from "./useLoad";
import { workflowStatusLabels } from "./jobProgress";

const runStatusLabels: Record<RunStatus, string> = {
  waiting_user: "等待补充信息",
  queued: "排队中",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  cancelled: "已取消",
};

function RunBadge({ status }: { status: RunStatus }) {
  return <span className={`run-status ${status}`}>{runStatusLabels[status]}</span>;
}

export function WorkflowJobsPage() {
  const { data: serviceCalls, loading: serviceCallsLoading } = useLoad<SkillRun[]>("/runs?limit=50", []);
  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "任务" }]} />
    <PageTitle eyebrow="TASK CENTER" title="任务" description="查看运行进度、处理待办事项，或找回已生成的文件。" action={<Link className="button primary" to="/app"><Plus size={16} />开始新任务</Link>} />
    <TaskList labels={workflowStatusLabels} />
    <details className="task-center-section collapsible-section service-calls">
      <summary><div><h2>服务调用</h2><p>网页运行与 API Endpoint 调用</p></div><span>{serviceCalls.length}</span><ChevronDown /></summary>
      <div className="task-center-body">{serviceCallsLoading ? <div className="detail-loading compact" /> : serviceCalls.length ? <div className="runs-list">{serviceCalls.map((run) => <article className="panel run-row" key={run.id}><div className="run-row-main"><span className="skill-icon small"><Zap /></span><div><strong>{run.skill_name} <small>v{run.version}</small></strong><span>{run.invocation_type === "api" ? `API 调用${run.endpoint_slug ? ` · ${run.endpoint_slug}` : ""}` : "网页快捷运行"}</span></div></div><RunBadge status={run.status} /><div className="run-row-meta"><span>{new Date(run.created_at).toLocaleString("zh-CN")}</span><b>{run.latency_ms === null ? "—" : `${run.latency_ms}ms`}</b></div>{run.error_message && <p className="review-note">{run.error_code}：{run.error_message}</p>}</article>)}</div> : <EmptyState title="还没有服务调用" description="网页快捷运行或 API 调用后，记录会出现在这里。" />}</div>
    </details>
  </>;
}
