import { endpointInvokePath } from "./skillDisplay";
import type { Endpoint } from "./types";

type Example = { title: string; hint: string; code: string };

export function endpointExamples(endpoint: Pick<Endpoint, "slug" | "invocation_mode">, origin: string): Example[] {
  const url = origin + endpointInvokePath(endpoint);
  const curl = (method: string, path: string, ...args: string[]) =>
    [`curl -fsS -X ${method} "${url}${path}"`, '-H "X-SkillGo-Key: $SKILLGO_API_KEY"', ...args].join(" \\\n  ");

  if (endpoint.invocation_mode !== "async") {
    return [{
      title: "调用端点",
      hint: "在服务端设置环境变量 SKILLGO_API_KEY 后执行。",
      code: curl("POST", "", '-H "Content-Type: application/json"', `-d '{"input":{"content":"请总结这段内容"}}'`),
    }];
  }

  const artifact = "/$JOB_ID/artifacts/$ARTIFACT_ID";
  return [
    {
      title: "提交任务",
      hint: "在服务端设置 SKILLGO_API_KEY，替换输入文件。每个新任务使用不同的 Idempotency-Key，同一请求重试时保持不变。",
      code: curl("POST", "", '-H "Idempotency-Key: request-001"', '-F "file=@./input.docx"', '-F "instruction=请完整执行并生成产物"'),
    },
    {
      title: "查询进度",
      hint: "将提交结果中的完整 id 设为 JOB_ID。等待 status 变为 succeeded。若为 waiting_user，请先处理任务追问。",
      code: curl("GET", "/$JOB_ID"),
    },
    {
      title: "获取产物",
      hint: "从列表选择文件，将其 id 设为 ARTIFACT_ID。预览请选择未清理的 .html 或 .htm 文件。",
      code: curl("GET", "/$JOB_ID/artifacts"),
    },
    {
      title: "申请预览",
      hint: "已知 JOB_ID 和 ARTIFACT_ID 可直接执行。将示例来源替换为业务页面的协议、主机和端口，不带路径。省略请求体则仅允许 SkillGo 同源嵌入。",
      code: curl("POST", artifact + "/preview-url", '-H "Content-Type: application/json"', `-d '{"embed_origin":"https://reports.example.org"}'`),
    },
    {
      title: "嵌入 iframe",
      hint: "业务后端仅向有权限的前端返回 preview_url。把示例中的 preview_url 替换成响应字段值。链接随产物到期，最长 15 天，以 expires_at 为准。HTTPS 页面请使用 HTTPS 网关。",
      code: `<iframe id="report" title="报告预览" sandbox="allow-scripts"
  referrerpolicy="no-referrer" style="width:100%;height:80vh;border:0"></iframe>
<script>
  const preview_url = "/api/v1/artifact-preview?ticket=替换为实际签名";
  document.getElementById("report").src = new URL(preview_url, "${origin}").href;
</script>`,
    },
    {
      title: "下载文件",
      hint: "如需保存原文件，可跳过预览步骤。请将输出文件名改成实际文件名。",
      code: curl("GET", artifact + "/download", '-o "./report.html"'),
    },
  ];
}
