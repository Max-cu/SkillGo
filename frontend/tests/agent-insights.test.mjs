import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const bundle = buildSync({
  entryPoints: ["src/AgentInsights.tsx"], platform: "node", packages: "external",
  bundle: true, write: false, loader: { ".css": "empty" }, format: "cjs", jsx: "automatic",
});
const compiled = {};
new Function("module", "require", bundle.outputFiles[0].text)(compiled, createRequire(import.meta.url));
function render(data, overrides = {}) {
  const context_budget = { request_estimated_tokens: 257129, input_budget_tokens: 872000,
    pinned_estimated_tokens: 1200, tool_schema_estimated_tokens: 200, state_estimated_tokens: 200,
    latest_exchange_estimated_tokens: 350, retained_exchange_count: 8, dropped_exchange_count: 0, ...overrides };
  const events = [{ event_type: "reasoning", data: { turn: 9, context_budget, ...data } },
    { event_type: "tool", id: "abc", status: "succeeded", data: { turn: 9, tool: "command", duration_ms: 380 } }];
  return renderToStaticMarkup(createElement(compiled.exports.AgentInsights, { events, expanded: true }));
}

test("distinguish model time, first chunk, first progress and tool time", () => {
  const html = render({ model_requests: [{ duration_ms: 55380, first_chunk_ms: 1350, first_progress_ms: 55150 }] },
    { projection_ms: 0, context_tokens: 1000000, max_output_tokens: 128000, listing_tokens_saved_estimate: 3000,
      folded_stage_guides: 2, stage_tokens_saved_estimate: 17000 });
  for (const text of ["55.38 秒", "首个数据块 1.35 秒", "首次有效生成 55.15 秒", "380 毫秒",
    "上下文整理 0 毫秒", "输入占用 30%", "输入预算 872,000", "少传约 20,000 tokens"]) assert.ok(html.includes(text), text);
});

test("keep historical estimates and avoid timing claims on retries", () => {
  const html = render({ model_requests: [{ duration_ms: 2000, transport_attempts: 2, first_progress_ms: 10 }] },
    { input_budget_tokens: 512000, request_estimated_tokens: 429736 });
  assert.match(html, /输入占用 84%/);
  assert.doesNotMatch(html, /首次有效生成|总窗口|undefined|NaN/);
  assert.doesNotMatch(render({}), /模型请求|undefined|NaN/);
});
