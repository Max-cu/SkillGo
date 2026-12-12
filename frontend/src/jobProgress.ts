import type { WorkflowJob, WorkflowJobEvent, WorkflowJobStatus } from "./types";

export const workflowStatusLabels: Record<WorkflowJobStatus, string> = {
  created: "已创建",
  preparing: "准备中",
  queued: "排队中",
  running: "执行中",
  waiting_user: "等待补充信息",
  producing_artifacts: "生成产物",
  verifying: "校验产物",
  blocked: "等待运行环境",
  succeeded: "已完成",
  failed: "执行失败",
  cancelled: "已取消",
};

export const liveStatuses = new Set<WorkflowJobStatus>([
  "created", "preparing", "queued", "running", "producing_artifacts", "verifying",
]);

export type Update = Pick<WorkflowJob, "id" | "events" | "status" | "error_code" | "error_message" |
  "steps" | "artifacts" | "started_at" | "finished_at" | "updated_at" | "execution_plan" | "pending_question">;

export function progressQuery(events: WorkflowJobEvent[]) {
  const pending = events.filter(event => ["queued", "running", "waiting_user"].includes(event.status));
  // If more than 32 events can still change, replay the suffix after the first 32.
  const after = pending.length > 32 ? pending[32].sequence - 1 : events.at(-1)?.sequence ?? 0;
  const params = new URLSearchParams({ after: String(after) });
  pending.slice(0, 32).forEach(event => params.append("watch", String(event.sequence)));
  return params.toString();
}

export function applyProgress(job: WorkflowJob, update: Update): WorkflowJob {
  if (job.id !== update.id || !liveStatuses.has(job.status)) return job;
  const bySequence = new Map(job.events.map(event => [event.sequence, event]));
  update.events.forEach(event => bySequence.set(event.sequence, event));
  return { ...job, ...update, events: [...bySequence.values()] };
}
