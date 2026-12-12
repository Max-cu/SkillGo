import type { Endpoint } from "./types";

export function endpointInvokePath(endpoint: Pick<Endpoint, "slug" | "invocation_mode">) {
  return endpoint.invocation_mode === "async"
    ? `/api/v1/workflow-endpoints/${endpoint.slug}/jobs`
    : `/api/v1/invoke/${endpoint.slug}`;
}

export function formatPackageSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
