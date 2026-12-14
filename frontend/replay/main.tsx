import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowRight, Check, ChevronLeft, ChevronRight, CircleAlert, Database, FileSearch,
  Layers3, ListChecks, Pause, Play, RotateCcw, ShieldCheck, SquareTerminal, TriangleAlert, Workflow } from "lucide-react";
import { AgentInsights } from "../src/AgentInsights";
import type { WorkflowJobEvent } from "../src/types";
import "./style.css";

type Recording = {
  probes: number; scans: number;
  events: WorkflowJobEvent[]; calls: string[]; bytes: number; error: string; excerpt: string;
  replies: { error_code?: string; skipped?: boolean }[];
};
declare const __SAMPLES__: Record<string, Record<string, Recording>>;
const samples = __SAMPLES__;
const scenarios = [
  { key: "prepared", icon: Layers3, label: "单 Skill 启动", title: "上传时准备依赖，运行时直接执行",
    task: "报告 Skill 指定使用 six 1.17.0 和包内脚本。两版均启用依赖预构建与直接执行 Skill 流程。" },
  { key: "recall", icon: FileSearch, label: "长日志回查", title: "在 840 行日志中找到异常记录",
    task: "对账程序返回 47,044 字节的日志。异常藏在第 0420 号记录，首尾都看不到它。" },
  { key: "failed", icon: Workflow, label: "失败后停止导出", title: "准备失败，还要继续导出吗？",
    task: "模型在同一轮提出准备和导出两项操作。准备命令因为缺少必填列而失败。" },
  { key: "invalid", icon: ListChecks, label: "整组参数预检", title: "第二个调用缺少参数",
    task: "模型一次提出两条命令，第二条的参数列表为空。观察第一条命令是否会提前修改工作区。" },
];
const digits = (value: number) => value.toLocaleString("en-US");
const budgetOf = (record: Recording, turn: number) => record.events.find(e =>
  e.event_type === "reasoning" && e.data.turn === turn)!.data.context_budget as Record<string, number>;

function Lab() {
  const [scene, choose] = useState(0);
  const [budget, changeBudget] = useState(30000);
  const { key, task, title } = scenarios[scene];
  const recall = key === "recall";
  const prepared = key === "prepared";
  const chart = recall || prepared;
  const failed = key === "failed";
  const fixture = key + "-" + (prepared ? 48000 : recall ? budget : 30000);
  const before = samples["7b61c62"][fixture], current = samples.current[fixture];
  const [step, move] = useState(99);
  const [playing, play] = useState(false);
  const end = current.events.length - 1;
  const cursor = Math.min(step, end);
  const next = budgetOf(current, 2);
  const original = budgetOf(before, 2);
  const compact = !!next.recalled_output_excerpts;
  const value = (item: Recording) => prepared ? budgetOf(item, 1).request_estimated_tokens :
    budgetOf(item, 2).minimum_required_tokens;
  const max = Math.max(recall ? budget : 0, value(current), value(before)) * 1.07;
  const lines = current.excerpt?.split("\\n").slice(1, -1);
  const active = current.events[cursor];
  const steps = prepared ? [
    ["装配当前 Skill 的上下文", "带入完整 SKILL.md、已确认的依赖和用户请求。"],
    ["运行 scripts/report.py", "直接使用指定镜像，按包内流程执行一次。"],
    ["读取脚本结果", "保留实际执行证据，确认交付路径。"],
    ["交付 answer.txt", "模拟沙箱生成文件，Worker 已接收入库。"],
  ] : recall ? [
    ["模型请求对账", "根据当前 Skill 装配工具清单。"],
    ["执行 prepare", "沙箱返回 " + digits(current.bytes) + " 字节，执行一次。"],
    compact ? ["保留首尾与回查编号", "输出保留在任务内，记录为操作 #1。"] :
      ["保留全部输出", "空间充足，完整日志直接进入下一轮。"],
    ["回查操作 #1", "recall_result 读取 320 个字符，无需重跑。"],
    ["定位到第 0420 号记录", "回查窗口中包含 reconcile=REVIEW。"],
  ] : failed ? [
    ["校验两条命令", "两组参数都满足静态要求。"],
    ["prepare 执行失败", "缺少必填列，退出码为 1。"],
    ["跳过 export", "保留调用编号，返回 PRIOR_TOOL_FAILED。"],
    ["交还模型处理", "两条调用都有对应的结果，可继续诊断。"],
  ] : [
    ["收到两条命令", "第一条参数正常，第二条 argv 为空。"],
    ["暂缓第一条命令", "整组预检没有通过，prepare 未执行。"],
    ["拒绝无效参数", "为第二条调用返回参数校验错误。"],
    ["交还模型修正", "两个调用编号都已收到错误反馈。"],
  ];

  useEffect(() => {
    if (!playing) return;
    const id = window.setTimeout(() => {
      if (cursor < end) move(cursor + 1);
      else play(false);
    }, 1350);
    return () => window.clearTimeout(id);
  }, [cursor, playing, end]);
  function seek(index: number) { move(index); play(false); }

  return <>
    <header className="mast"><div className="wrap">
      <div className="brand"><i><Layers3 size={23} strokeWidth={2.2}/></i>SkillGo</div>
      <span className="where">智能体实验室</span><span className="tag"><i/> 离线回放</span>
    </div></header>
    <main className="wrap">
      <section className="intro">
        <div><div className="kicker">AGENT REPLAY <span>/</span> 0{scene + 1} — 04</div>
          <h1>智能体执行对比</h1></div>
        <nav aria-label="对比场景">{scenarios.map(({ label, icon: Icon }, i) =>
          <button key={label} aria-pressed={i === scene} onClick={() => { choose(i); seek(99); }}>
            <Icon size={17}/>{label}</button>)}</nav>
      </section>
      <div className="subject">
        <div><h2>{title}</h2><p>{task}</p></div>
        {recall && <div className="select"><small>模型输入预算 · tokens</small>
          <div>{[22000, 30000, 48000].map(size =>
            <button key={size} aria-pressed={size === budget} onClick={() => { changeBudget(size); seek(99); }}>{digits(size)}</button>
          )}</div></div>}
      </div>
      <div className="grid">
        <div className="column">
          <section className="panel compare">
            <h3>{prepared ? "首轮模型输入" : recall ? "第 2 轮最低输入需求" : "沙箱实际执行的命令"}<small>{chart ? "估算 tokens" : "按调用顺序"}</small></h3>
            {[before, current].map((item, index) => {
              const amount = value(item);
              const state = prepared ? item.probes ? "重新探测" : "复用核验" :
                recall ? item.error ? "超出预算" : "可以继续" : index ?
                failed ? "导出已跳过" : "整组已拦截" : failed ? "仍然导出" : "部分执行";
              return <div key={index} className={"series " + (index ? "new" : "old")}>
                <div className="line"><b>{index ? "优化分支" : "原版 · 7b61c62"}</b>
                  <span className={index || (recall && !item.error) ? "good" : "warn"}>{state}</span>
                  <strong>{chart ? digits(amount) : item.calls.length + " 次"}</strong></div>
                {chart ? <div className="rail">
                  <div style={{width: 100 * amount / max + "%"}}/>
                  {recall && <i title={"预算 " + digits(budget)} style={{left: 100 * budget / max + "%"}} />}
                </div> : <div className="commands">{item.calls.length ? item.calls.map((cmd, n) => <div key={cmd}>
                  {n > 0 && <ArrowRight size={15}/>}<code>{cmd}</code></div>) : "无命令进入沙箱"}</div>}
              </div>;
            })}
            <div className="verdict"><ShieldCheck size={21}/><div><b>
              {prepared ? "少 " + digits(value(before) - value(current)) + " 个输入 tokens，保留完整 Skill 指令" :
                recall ? compact ? "回查异常行，命令只执行一次" : "预算足够，直接使用完整日志" :
                failed ? "避免使用不完整的数据导出" : "参数错误不会留下半成品"}</b>
              <p>{prepared ? "环境探测 " + before.probes + " → " + current.probes + " 次，首次工作区扫描 " +
                before.scans + " → " + current.scans + " 次。两版都只执行了一次报告脚本。" :
                recall ? compact ? "第二轮的最低输入需求减少 " + digits(original.minimum_required_tokens - next.minimum_required_tokens) +
                " tokens。读取中段会多一次工具调用。" : "两版都能继续。优化版省下了不适用于当前任务的工具定义和提示词。" :
                failed ? "只阻止后续写入和执行，仍允许读取文件或回查历史结果。" :
                "静态校验先检查整组参数。运行时错误仍需逐条处理，已执行的操作不会回滚。"}</p>
            </div></div>
            {prepared && <p className="note">样例环境含 201 个包。原始安装清单保存在工作区，模型可按需查阅。</p>}
            {recall && <p className="note">竖线为输入预算。估算值包含工具定义，仅用于比较上下文能否容纳请求。</p>}
          </section>
          <section className="terminal">
            <h3><SquareTerminal size={17}/>{prepared ? "两阶段执行" : recall ? compact ? "结果回查" : "完整日志" : "工具返回"}<small>{prepared ? "prepared-report" : recall ?
              compact ? "recall_result · #1" : "command · #1" : "native tool calls"}</small></h3>
            {prepared ? <pre>
              <div>UPLOAD    requirements.txt → six==1.17.0</div>
              <div>READY     已绑定镜像 · 模拟构建结果</div>
              {cursor >= 1 && <div>RUN       python3 {current.calls[0]}</div>}
              {cursor >= 3 && <div className="match">OUTPUT    /workspace/output/answer.txt</div>}
            </pre> : recall && compact ? cursor >= 3 ? <pre>{lines.map(line => <div key={line} className={line.includes("REVIEW") ? "match" : ""}>{line}</div>)}</pre> :
              <pre>播放至回查步骤后可查看日志片段…</pre> :
              recall ? <pre>stdout   {digits(current.bytes)} bytes · 840 rows{"\n"}<span className="match">reconcile=REVIEW</span> 已包含在完整返回中，无需回查。</pre> :
              <pre>{current.replies.map((reply, i) => <div key={i} className={i === 1 ? "match" : ""}>
                {cursor >= i + 1 ? "t1_" + i + "   " + reply.error_code + (reply.skipped ? "   [skipped]" : "") : "等待返回…"}</div>)}</pre>}
          </section>
        </div>
        <section className="panel trace">
          <h3>优化版执行过程<small>{cursor + 1} / {end + 1}</small></h3>
          <div className="steps">
            {current.events.map((event, i) => {
              const Icon = event.status === "failed" ? CircleAlert : event.status === "skipped" ? TriangleAlert :
                event.data.tool === "recall_result" ? Database : Check;
              return <button key={event.id} className={i < cursor ? "past" : i === cursor ? "now" : ""}
                aria-current={i === cursor ? "step" : undefined} onClick={() => seek(i)}>
                <i>{i <= cursor ? <Icon size={16}/> : i + 1}</i>
                <span><b>{steps[i][0]}</b><small>{steps[i][1]}</small></span></button>;
            })}
          </div>
          <div className="controls">
            <button aria-label="上一步" disabled={!cursor} onClick={() => seek(cursor - 1)}><ChevronLeft size={17}/></button>
            <button className="primary" onClick={() => {
              if (!playing && cursor === end) move(0);
              play(!playing);
            }}>{playing ? <Pause size={16}/> : cursor === end ? <RotateCcw size={16}/> : <Play size={16}/>}
              {playing ? "暂停" : cursor === end ? "重新播放" : "继续播放"}</button>
            <button aria-label="下一步" disabled={cursor === end} onClick={() => seek(cursor + 1)}><ChevronRight size={17}/></button>
          </div>
          <div className="sub" aria-live="polite">当前第 {String(active.data.turn)} 轮 · {steps[cursor][0]}</div>
          <AgentInsights key={fixture} events={current.events.slice(0, cursor + 1)} />
        </section>
      </div>
      <footer><b>回放说明</b> 同一脚本分别运行两版 Worker。模型回复和沙箱输出为模拟数据，编排与预算来自实际代码。仅回放关键步骤，不连接线上服务。</footer>
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(<Lab />);
