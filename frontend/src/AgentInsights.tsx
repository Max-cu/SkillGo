import { useMemo, useState } from "react";
import { ChartNoAxesColumn, ChevronDown } from "lucide-react";
import type { WorkflowJobEvent } from "./types";
import "./AgentInsights.css";

type Budget = Record<string, number>;
const format = (value: number) => value.toLocaleString("zh-CN");
function inspect(events: WorkflowJobEvent[]) {
  const rounds = new Map<number, { turn: number; budget: Budget; data: WorkflowJobEvent["data"]; tools: WorkflowJobEvent[] }>();
  for (const event of events) {
    const turn = Number(event.data?.turn);
    if (!turn) continue;
    const budget = event.data.context_budget as Budget | undefined;
    if (event.event_type === "reasoning" && budget?.input_budget_tokens) {
      rounds.set(turn, { turn, budget, data: event.data, tools: [] });
    } else if (event.event_type === "tool") rounds.get(turn)?.tools.push(event);
  }
  return Array.from(rounds.values());
}

export function AgentInsights({ events, expanded = false }: { events: WorkflowJobEvent[]; expanded?: boolean }) {
  const rounds = useMemo(() => inspect(events), [events]);
  const [selected, select] = useState(0);
  const [open, toggle] = useState(expanded);
  const round = rounds.find(item => item.turn === selected) || rounds.at(-1);
  if (!round) return null;
  const { turn, budget: b, data, tools } = round;
  const usage = data.provider_usage as { output_tokens?: number; input_tokens?: number } | undefined;
  const tokens = b.request_estimated_tokens ?? b.minimum_required_tokens;
  const share = Math.ceil(tokens * 100 / b.input_budget_tokens);
  const segments: [string, number][] = [
    ["固定指令", b.pinned_estimated_tokens], ["工具定义", b.tool_schema_estimated_tokens],
    ["执行状态", b.state_estimated_tokens], ["最近一轮", b.latest_exchange_estimated_tokens],
  ];
  segments.push(["其他历史与预留", Math.max(0, tokens - segments.reduce((total, [, n]) => total + n, 0))]);
  return <div className="sg-inspect">
    <button className="sg-inspect-head" type="button" aria-expanded={open} onClick={() => toggle(!open)}>
      <ChartNoAxesColumn size={17} /><b>上下文与工具</b>
      <span>第 {turn} 轮 · {share > 100 ? "超出输入预算" : "输入占用 " + share + "%"}</span>
      <ChevronDown size={15} />
    </button>
    {open && <div className="sg-inspect-panel">
      <div className="sg-inspect-line">
        <label>轮次 <select value={selected === turn ? turn : 0} onChange={e => select(Number(e.target.value))}>
          <option value={0}>跟随最新</option>
          {rounds.map(item => <option key={item.turn} value={item.turn}>第 {item.turn} 轮</option>)}
        </select></label>
        <span>输入估算 <strong>{format(tokens)}</strong> / {format(b.input_budget_tokens)} tokens</span>
      </div>
      {b.context_tokens === b.input_budget_tokens + b.max_output_tokens && <div className="sg-inspect-line">
        <span>总窗口 {format(b.context_tokens)} − 输出预留 {format(b.max_output_tokens)} = 输入预算 {format(b.input_budget_tokens)}</span>
      </div>}
      <div className="sg-meter" aria-hidden>{segments.map(([key, value]) =>
        <i key={key} style={{ width: (100 * value / Math.max(tokens, b.input_budget_tokens)) + "%" }} />)}</div>
      <div className="sg-legend">{segments.map(([key, value]) =>
        <span key={key}><i />{key} {format(value)}</span>)}</div>
      <div className="sg-inspect-line">
        {usage?.input_tokens != null && <span>接口报告输入 {format(usage.input_tokens)} tokens</span>}
        {usage?.output_tokens != null ? <span>接口报告输出 {format(usage.output_tokens)} tokens</span> :
          typeof data.output_estimated_tokens === "number" &&
            <span title="根据保存的回复和工具参数大小估算，可能不含服务端推理。">回复消息估算 {format(data.output_estimated_tokens)} tokens（接口未报告输出）</span>}
      </div>
      {!!b.folded_stage_guides && <div className="sg-inspect-line">
        <span>已收起 {b.folded_stage_guides} 份前序阶段说明，可随时回读 · 本轮少传约 {format(b.stage_tokens_saved_estimate)} tokens</span>
      </div>}
      <div className="sg-inspect-line">
        {b.request_estimated_tokens == null ? "必需内容超出预算，未发起模型请求" :
          <span>保留 {b.retained_exchange_count} 轮 · 移出 {b.dropped_exchange_count} 轮 · 已索引 {b.indexed_result_count ?? 0} 条结果</span>}
        {!!b.recalled_output_excerpts && <strong>{b.recalled_output_excerpts} 条长输出已提取首尾</strong>}
      </div>
      {tools.map(({ id, data, status }) => <div className="sg-inspect-tool" key={id}>
        <code>{data.operation ? "#" + String(data.operation) + " " : ""}{String(data.tool || "工具")}</code>
        <span data-status={status}>{status === "skipped" || data.skipped ? "已跳过" :
          status === "failed" ? "失败" : data.cache_hit ? "复用结果" : status === "succeeded" ?
          data.tool === "recall_result" ? "回查历史" : "已完成" : status === "running" ? "执行中" : status}</span>
      </div>)}
    </div>}
  </div>;
}
