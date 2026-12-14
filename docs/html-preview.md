# 在业务平台预览 HTML 产物

业务后端先校验当前用户的报告访问权限，用该任务所属端点的密钥申请预览。把返回的相对地址拼成完整 URL 后交给前端。前端无需 API Key，也无需额外请求头。

```js
// 业务后端。三个 ID 取自有权访问的任务和产物列表。
const base = process.env.SKILLGO_ORIGIN; // 例如 http://10.2.14.138:3399
const path = `/api/v1/workflow-endpoints/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(artifactId)}/preview-url`;
const response = await fetch(new URL(path, base), {
  method: "POST",
  headers: {
    "X-SkillGo-Key": process.env.SKILLGO_KEY,
    "Content-Type": "application/json"
  },
  body: JSON.stringify({ embed_origin: "https://reports.example.org:8443" })
});
if (!response.ok) throw new Error(`签发失败 HTTP ${response.status}`);
const { preview_url, expires_at } = await response.json();
const iframeSrc = new URL(preview_url, base).href;
```

```html
<iframe title="报告预览" sandbox="allow-scripts" referrerpolicy="no-referrer" style="width:100%;height:80vh"></iframe>
```

前端把收到的完整地址赋给 iframe.src。新链接随任务产物保留期到期，从签发起最长 15 天，以 expires_at 为准。任务完成 12 天且保留期为 15 天时，链接只剩约 3 天。旧版 5 分钟链接需要重新申请。已加载的内容不会自动消失。持有链接的人可以在有效期内直接打开，请勿写入日志、分析系统或长期存储。业务后端返回链接时也应设置 Cache-Control 为 no-store。

- 把示例来源换成业务页面的 `location.origin`（协议、主机、非默认端口），由业务后端固定配置，不要直接转发浏览器提交的任意来源。禁止路径、尾斜杠和通配符。HTTPS 页面请使用 HTTPS 的 SkillGo 网关。嵌套 iframe 的所有父页面都需要满足同一来源限制。
- 不传 `embed_origin` 时只允许 SkillGo 同源嵌入。API 环境变量 `SKILLGO_PREVIEW_ORIGINS` 可设置逗号分隔的小写来源清单。留空时允许具备下载权限的端点密钥持有人为每个链接指定一个来源。清单收紧、端点删除、禁用或换密钥后，旧链接会重新校验。
- 登录用户可用 Bearer 凭据 POST `/api/v1/jobs/{job_id}/artifacts/{artifact_id}/preview-url`，仅限同源。预览 GET 请求经配套 Nginx 的精确路径转发，其他代理也应避免记录含 ticket 的 URL。
- 只支持 .html 和 .htm，按 UTF-8 原样返回，允许内联样式和 data 图片、字体。预览支持内联 JavaScript、Canvas、筛选和弹窗。iframe 需保留 allow-scripts，空 sandbox 会禁用交互。不要添加 allow-same-origin。外部脚本、联网请求、表单提交和访问父页面数据仍受限。原 download 接口保持附件下载。
- 预览链接无效或过期返回 403，产物已清理返回 410，非 HTML 返回 415。
