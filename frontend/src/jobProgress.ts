import type { WorkflowJob, WorkflowJobEvent, WorkflowJobStatus } from "./types";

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
