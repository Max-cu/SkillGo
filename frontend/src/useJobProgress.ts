import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { WorkflowJob } from "./types";
import { liveStatuses, progressQuery, type Update } from "./jobProgress";
export { applyProgress, liveStatuses } from "./jobProgress";

export function useJobProgress(jobs: WorkflowJob[], accept: (update: Update) => void) {
  const current = useRef({ jobs, accept });
  const [offline, setOffline] = useState(false);
  useEffect(() => { current.current = { jobs, accept }; });
  const key = jobs.filter(job => liveStatuses.has(job.status)).map(job => job.id).join(",");
  useEffect(() => {
    setOffline(false);
    if (!key) return;
    let timer = 0;
    let failures = 0;
    let request: AbortController | null = null;
    let disposed = false;
    async function refresh() {
      if (disposed || document.hidden || request) return;
      const controller = new AbortController();
      request = controller;
      const active = current.current.jobs.filter(job => liveStatuses.has(job.status));
      const results = await Promise.allSettled(active.map(async job => {
        const update = await api<Update>('/jobs/' + job.id + '/progress?' + progressQuery(job.events),
          { signal: controller.signal });
        if (!disposed && !controller.signal.aborted) current.current.accept(update);
      }));
      if (disposed || controller.signal.aborted) return;
      request = null;
      failures = results.some(r => r.status === "rejected") ? failures + 1 : 0;
      setOffline(failures > 0);
      timer = window.setTimeout(refresh, Math.min(30000, 1500 * 2 ** Math.min(failures, 5)));
    }
    function pause() {
      window.clearTimeout(timer);
      request?.abort();
      request = null;
    }
    function visibility() {
      pause();
      if (!document.hidden) void refresh();
    }
    timer = window.setTimeout(refresh, 1000);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", visibility);
    return () => {
      disposed = true;
      pause();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", visibility);
    };
  }, [key]);
  return offline;
}
