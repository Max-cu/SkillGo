import {
  AlertTriangle, ChevronDown, FileCheck2, HardDrive, ShieldCheck, Trash2, UserRoundCheck, Users, Wifi,
  WifiOff,
} from "lucide-react";
import { useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import { gsap } from "gsap";
import { api } from "./api";
import { useAuth } from "./auth";
import { Breadcrumbs, EmptyState, PageTitle, roleLabels, skillTypeLabels, StatusBadge } from "./components";
import type { Role, SkillVersion, StorageOverview, User } from "./types";
import { useLoad } from "./useLoad";

gsap.registerPlugin(useGSAP);

function formatStorageBytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function AdminReviewsPage() {
  const { data: versions, setData, loading } = useLoad<SkillVersion[]>("/admin/reviews", []);
  const { data: publishedVersions, setData: setPublishedVersions, loading: publishedLoading } = useLoad<SkillVersion[]>("/admin/skill-versions/published", []);
  const [reviewTarget, setReviewTarget] = useState<SkillVersion | null>(null);
  const [decision, setDecision] = useState<"approve" | "reject">("approve");
  const [note, setNote] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [networkEnabled, setNetworkEnabled] = useState(false);
  const [networkBusyId, setNetworkBusyId] = useState("");

  function openReview(version: SkillVersion, nextDecision: "approve" | "reject") {
    setReviewTarget(version); setDecision(nextDecision); setNote(""); setReviewError(""); setNetworkEnabled(version.network_enabled);
  }

  async function confirmReview() {
    if (!reviewTarget || reviewBusy) return;
    if (decision === "reject" && !note.trim()) { setReviewError("驳回时必须填写原因"); return; }
    setReviewBusy(true); setReviewError("");
    try {
      const updated = await api<SkillVersion>(`/admin/reviews/${reviewTarget.id}/${decision}`, { method: "POST", body: JSON.stringify({ note: note.trim(), network_enabled: decision === "approve" && networkEnabled }) });
      setData(versions.filter((item) => item.id !== reviewTarget.id));
      if (decision === "approve") setPublishedVersions([updated, ...publishedVersions.filter((item) => item.id !== updated.id)]);
      setReviewTarget(null); setNote("");
    } catch (reason) { setReviewError(reason instanceof Error ? reason.message : "审核操作失败"); }
    finally { setReviewBusy(false); }
  }

  async function togglePublishedNetwork(version: SkillVersion) {
    if (networkBusyId) return;
    setNetworkBusyId(version.id); setReviewError("");
    try {
      const updated = await api<SkillVersion>(`/admin/skill-versions/${version.id}/network-access`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !version.network_enabled }),
      });
      setPublishedVersions(publishedVersions.map((item) => item.id === updated.id ? updated : item));
    } catch (reason) {
      setReviewError(reason instanceof Error ? reason.message : "联网权限修改失败");
    } finally { setNetworkBusyId(""); }
  }

  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "发布审核" }]} />
    <PageTitle eyebrow="MODERATION" title="发布审核" description="检查版本内容、权限申请、类型和包哈希，再决定是否进入社区。" />
    {loading ? <div className="panel detail-loading" /> : versions.length ? <div className="review-grid">{versions.map((version) => <article className="review-card" key={version.id}><div className="review-card-head"><span className="skill-icon"><FileCheck2 /></span><div><span className="eyebrow">{version.skill_name}</span><h3>v{version.version}</h3></div><StatusBadge status={version.status} /></div><dl><div><dt>类型</dt><dd>{skillTypeLabels[version.skill_type]}</dd></div><div><dt>包摘要</dt><dd><code>{version.package_sha256.slice(0, 16)}…</code></dd></div><div><dt>联网分析</dt><dd>{version.execution_mode !== "sandbox_required" ? "无需沙箱联网" : version.runtime_requirements.network ? "可能需要联网" : "未发现联网需求"}</dd></div></dl><div className="review-actions"><button className="button danger" onClick={() => openReview(version, "reject")}>驳回</button><button className="button primary" onClick={() => openReview(version, "approve")}><UserRoundCheck size={17} />批准发布</button></div></article>)}</div> : <EmptyState icon={ShieldCheck} title="审核队列为空" description="所有提交的 Skill 版本都已经处理。" />}
    <section className="published-network-panel panel"><div className="panel-heading"><div><h2>已发布版本联网</h2><p>运行联网默认关闭。开启后，该版本所在的任务沙箱可以访问网络，当前不限制目标域名。</p></div></div>{publishedLoading ? <div className="detail-loading" /> : publishedVersions.filter((version) => version.execution_mode === "sandbox_required").length ? <div className="published-network-list">{publishedVersions.filter((version) => version.execution_mode === "sandbox_required").map((version) => <article key={version.id}><span className={version.network_enabled ? "enabled" : "disabled"}>{version.network_enabled ? <Wifi /> : <WifiOff />}</span><div><strong>{version.skill_name}</strong><small>v{version.version} · {version.runtime_requirements.network ? "检测到联网需求" : "未发现联网需求"}</small></div><button className={`button compact ${version.network_enabled ? "danger" : "secondary"}`} type="button" disabled={networkBusyId === version.id} onClick={() => void togglePublishedNetwork(version)}>{networkBusyId === version.id ? "正在修改…" : version.network_enabled ? "关闭联网" : "开启联网"}</button></article>)}</div> : <p className="published-network-empty">还没有已发布的沙箱 Skill 版本。</p>}</section>
    {reviewError && !reviewTarget && <div className="form-error" aria-live="polite">{reviewError}</div>}
    {reviewTarget && <div className="modal-backdrop" role="presentation"><section className={`confirm-dialog review-dialog ${decision}`} role="dialog" aria-modal="true" aria-labelledby="review-dialog-title"><span className="confirm-icon">{decision === "approve" ? <UserRoundCheck /> : <AlertTriangle />}</span><h2 id="review-dialog-title">{decision === "approve" ? `批准发布 v${reviewTarget.version}` : `驳回版本 v${reviewTarget.version}`}</h2><p>{decision === "approve" ? "批准后版本内容保持不可变；运行联网由管理员控制并可在发布后关闭。" : "请写明具体原因，作者会在版本管理页看到这条审核意见。"}</p>{decision === "approve" && reviewTarget.execution_mode === "sandbox_required" && <label className={`network-approval-toggle ${networkEnabled ? "enabled" : ""}`}><input type="checkbox" checked={networkEnabled} disabled={reviewBusy} onChange={(event) => setNetworkEnabled(event.target.checked)} /><span>{networkEnabled ? <Wifi /> : <WifiOff />}</span><div><strong>运行联网</strong><small>{networkEnabled ? "已允许该版本的任务沙箱访问网络；当前不限制目标域名。" : reviewTarget.runtime_requirements.network ? "平台检测到联网需求，但默认保持断网。" : "默认关闭；仅在确认确有需要时开启。"}</small></div></label>}<label>{decision === "approve" ? "审核备注（可选）" : "驳回原因"}<textarea value={note} rows={4} maxLength={4000} autoFocus placeholder={decision === "approve" ? "例如：已核对脚本和运行权限" : "说明需要修改的内容或权限问题"} onChange={(event) => { setNote(event.target.value); setReviewError(""); }} /></label>{reviewError && <div className="form-error" aria-live="polite">{reviewError}</div>}<div><button className="button ghost" type="button" disabled={reviewBusy} onClick={() => setReviewTarget(null)}>取消</button><button className={`button ${decision === "approve" ? "primary" : "danger"}`} type="button" disabled={reviewBusy} onClick={confirmReview}>{reviewBusy ? "正在提交…" : decision === "approve" ? "确认批准" : "确认驳回"}</button></div></section></div>}
  </>;
}

export function AdminUsersPage() {
  const { user: actor } = useAuth();
  const { data: users, setData } = useLoad<User[]>("/admin/users", []);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busyUserId, setBusyUserId] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [userMessage, setUserMessage] = useState("");
  const memberUsers = users.filter((user) => user.role === "user");
  const administratorUsers = users.filter((user) => user.role !== "user");

  async function toggle(user: User) {
    setBusyUserId(user.id); setUserMessage("");
    try { const updated = await api<User>(`/admin/users/${user.id}`, { method: "PATCH", body: JSON.stringify({ is_active: !user.is_active }) }); setData(users.map((item) => item.id === user.id ? updated : item)); }
    catch (reason) { setUserMessage(reason instanceof Error ? reason.message : "账号状态更新失败"); }
    finally { setBusyUserId(""); }
  }
  async function role(user: User, role: Role) {
    setBusyUserId(user.id); setUserMessage("");
    try { const updated = await api<User>(`/super-admin/users/${user.id}/role`, { method: "PATCH", body: JSON.stringify({ role }) }); setData(users.map((item) => item.id === user.id ? updated : item)); }
    catch (reason) { setUserMessage(reason instanceof Error ? reason.message : "平台角色更新失败"); }
    finally { setBusyUserId(""); }
  }
  async function approveAdmin(user: User) {
    setBusyUserId(user.id); setUserMessage("");
    try {
      const updated = await api<User>(`/super-admin/users/${user.id}/approve-admin`, { method: "POST" });
      setData(users.map((item) => item.id === user.id ? updated : item));
      setUserMessage(`已批准 ${user.display_name} 的管理员申请。`);
    } catch (reason) { setUserMessage(reason instanceof Error ? reason.message : "管理员申请审批失败"); }
    finally { setBusyUserId(""); }
  }
  function selectUser(userId: string, checked: boolean) { setSelectedUserIds((current) => checked ? [...new Set([...current, userId])] : current.filter((id) => id !== userId)); }
  async function deleteSelectedUsers() {
    if (!selectedUserIds.length || deleteBusy) return;
    setDeleteBusy(true); setUserMessage("");
    try {
      await api<{ message: string }>("/super-admin/users/delete", { method: "POST", body: JSON.stringify({ user_ids: selectedUserIds }) });
      setData(users.filter((user) => !selectedUserIds.includes(user.id)));
      setUserMessage(`已永久删除 ${selectedUserIds.length} 个账号及其个人数据。`);
      setSelectedUserIds([]); setDeleteOpen(false);
    } catch (reason) { setUserMessage(reason instanceof Error ? reason.message : "账号删除失败"); setDeleteOpen(false); }
    finally { setDeleteBusy(false); }
  }
  function renderManagedUser(user: User) {
    const awaitingApproval = user.role === "admin" && !user.is_active;
    const isSuperAdmin = user.role === "super_admin";
    const canToggle = user.id !== actor?.id && (user.role === "user" || actor?.role === "super_admin");
    return <article className={`user-management-row${isSuperAdmin ? " super-admin" : ""}${selectedUserIds.includes(user.id) ? " selected" : ""}`} key={user.id}>
      <span className="user-select-slot">{actor?.role === "super_admin" && <input type="checkbox" aria-label={`选择账号 ${user.display_name}`} disabled={user.id === actor.id} checked={selectedUserIds.includes(user.id)} onChange={(event) => selectUser(user.id, event.target.checked)} />}</span>
      <span className="user-cell"><i>{user.display_name.slice(0, 1).toUpperCase()}</i><span><strong>{user.display_name}</strong><small>{user.email}</small></span></span>
      <span className="user-role-slot">{actor?.role === "super_admin" && user.id !== actor.id && !isSuperAdmin ? <select disabled={busyUserId === user.id} value={user.role} aria-label={`修改 ${user.display_name} 的角色`} onChange={(event) => void role(user, event.target.value as Role)}><option value="user">成员</option><option value="admin">管理员</option></select> : <b className={`role-pill${isSuperAdmin ? " super-admin" : ""}`}>{roleLabels[user.role]}</b>}</span>
      <span className={`user-account-status${awaitingApproval ? " pending-account" : ""}`}><i className={user.is_active ? "dot active" : "dot"} />{awaitingApproval ? "待审核" : user.is_active ? "正常" : "已停用"}</span>
      <span className="user-joined-at">{new Date(user.created_at).toLocaleDateString("zh-CN")}</span>
      <span className="user-row-actions">{awaitingApproval ? actor?.role === "super_admin" ? <button className="text-button" disabled={busyUserId === user.id} onClick={() => void approveAdmin(user)}>{busyUserId === user.id ? "处理中…" : "批准"}</button> : <small className="approval-waiting">等待超级管理员</small> : canToggle ? <button className="text-button" disabled={busyUserId === user.id} onClick={() => void toggle(user)}>{busyUserId === user.id ? "处理中…" : user.is_active ? "停用" : "启用"}</button> : null}</span>
    </article>;
  }
  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "用户管理" }]} />
    <PageTitle eyebrow="ADMINISTRATION" title="用户管理" description="成员注册后直接启用；管理员申请由唯一的超级管理员审核。" action={actor?.role === "super_admin" ? <button className="button danger" type="button" disabled={!selectedUserIds.length} onClick={() => setDeleteOpen(true)}><Trash2 size={16} />删除所选账号{selectedUserIds.length ? `（${selectedUserIds.length}）` : ""}</button> : undefined} />
    {userMessage && <div className="user-admin-message" role="status">{userMessage}</div>}
    <div className="user-role-groups">
      <details className="user-role-group"><summary><span className="user-group-icon"><Users /></span><span><strong>成员</strong><small>普通账号，注册后可直接使用平台</small></span><b>{memberUsers.length}</b><ChevronDown /></summary><div className="user-group-list">{memberUsers.map(renderManagedUser)}</div></details>
      <details className="user-role-group administrators"><summary><span className="user-group-icon"><ShieldCheck /></span><span><strong>管理员</strong><small>包含管理员与唯一的超级管理员</small></span><b>{administratorUsers.length}</b><ChevronDown /></summary><div className="user-group-list">{administratorUsers.map(renderManagedUser)}</div></details>
    </div>
    {deleteOpen && <div className="modal-backdrop" role="presentation"><section className="confirm-dialog user-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-users-title"><span className="confirm-icon"><AlertTriangle /></span><h2 id="delete-users-title">永久删除 {selectedUserIds.length} 个账号？</h2><p>账号、会话、附件、历史任务和产物会永久删除，无法恢复。仍拥有 Skill 或正在运行任务的账号会被系统阻止删除。</p><div className="selected-user-summary">{users.filter((user) => selectedUserIds.includes(user.id)).map((user) => <span key={user.id}>{user.display_name}<small>{user.email}</small></span>)}</div><div><button className="button ghost" type="button" disabled={deleteBusy} onClick={() => setDeleteOpen(false)}>取消</button><button className="button danger" type="button" disabled={deleteBusy} onClick={() => void deleteSelectedUsers()}><Trash2 size={16} />{deleteBusy ? "正在删除…" : "确认永久删除"}</button></div></section></div>}
  </>;
}

function StorageDonut({ data }: { data: StorageOverview }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);
  const percentRef = useRef<HTMLElement>(null);
  const usedPercent = data.disk_total_bytes > 0
    ? Math.min(100, Math.max(0, data.disk_used_bytes / data.disk_total_bytes * 100))
    : 0;

  useGSAP(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finalOffset = 100 - usedPercent;
    if (reducedMotion) {
      gsap.set(ringRef.current, { strokeDashoffset: finalOffset });
      if (percentRef.current) percentRef.current.textContent = `${Math.round(usedPercent)}%`;
      return;
    }
    const counter = { value: 0 };
    const timeline = gsap.timeline({ defaults: { ease: "power3.out" } });
    timeline
      .fromTo(".storage-donut-visual", { autoAlpha: 0, scale: 0.92 }, { autoAlpha: 1, scale: 1, duration: 0.7 })
      .fromTo(ringRef.current, { strokeDashoffset: 100 }, { strokeDashoffset: finalOffset, duration: 1.1 }, 0.12)
      .to(counter, {
        value: usedPercent,
        duration: 1.05,
        onUpdate: () => {
          if (percentRef.current) percentRef.current.textContent = `${Math.round(counter.value)}%`;
        },
      }, 0.12)
      .fromTo(".storage-disk-stat", { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: 0.45, stagger: 0.07 }, 0.28)
      .fromTo(".storage-category-fill", { scaleX: 0 }, { scaleX: 1, duration: 0.65, stagger: 0.08 }, 0.38);
  }, { scope: rootRef, dependencies: [usedPercent], revertOnUpdate: true });

  return <div className="storage-overview" ref={rootRef}>
    <div className="storage-donut-visual">
      <svg viewBox="0 0 220 220" role="img" aria-label={`服务器磁盘已使用 ${Math.round(usedPercent)}%`}>
        <circle className="storage-donut-track" cx="110" cy="110" r="82" pathLength="100" />
        <circle ref={ringRef} className="storage-donut-value" cx="110" cy="110" r="82" pathLength="100" strokeDasharray="100 100" />
      </svg>
      <div className="storage-donut-center"><strong ref={percentRef}>{Math.round(usedPercent)}%</strong><span>磁盘已使用</span></div>
    </div>
    <div className="storage-disk-summary">
      <div className="storage-disk-heading"><span className="eyebrow">SERVER DISK</span><h2>服务器磁盘空间</h2><p>数据来自当前部署节点，反映整台服务器的实际磁盘使用情况。</p></div>
      <dl>
        <div className="storage-disk-stat total"><dt><i />总容量</dt><dd>{formatStorageBytes(data.disk_total_bytes)}</dd></div>
        <div className="storage-disk-stat used"><dt><i />已使用</dt><dd>{formatStorageBytes(data.disk_used_bytes)}</dd></div>
        <div className="storage-disk-stat free"><dt><i />可用空间</dt><dd>{formatStorageBytes(data.disk_free_bytes)}</dd></div>
        <div className="storage-disk-stat skillgo"><dt><i />SkillGo 文件</dt><dd>{formatStorageBytes(data.skillgo_bytes)}</dd></div>
      </dl>
    </div>
  </div>;
}

export function AdminStoragePage() {
  const empty: StorageOverview = {
    retention_days: 15,
    disk_total_bytes: 0,
    disk_used_bytes: 0,
    disk_free_bytes: 0,
    skillgo_bytes: 0,
    managed_bytes: 0,
    categories: { conversation_attachments: 0, job_inputs: 0, artifacts: 0 },
    users: [],
    last_cleanup_at: null,
  };
  const { data, loading, error } = useLoad<StorageOverview>("/admin/storage", empty);

  const categoryCards = [
    ["对话附件", data.categories.conversation_attachments, "随对话保留 15 天"],
    ["任务输入", data.categories.job_inputs, "任务结束后保留 15 天"],
    ["生成产物", data.categories.artifacts, "生成后保留 15 天"],
  ] as const;

  return <>
    <Breadcrumbs items={[{ label: "工作台", to: "/app" }, { label: "存储管理" }]} />
    <PageTitle eyebrow="STORAGE LIFECYCLE" title="存储管理" description="查看部署服务器的磁盘空间与平台文件占用。对话文字、任务记录与审计信息不会被自动删除。" />
    {error && <div className="form-error">{error}</div>}
    {loading ? <div className="panel detail-loading" /> : <>
      <StorageDonut data={data} />
      <section className="storage-policy-banner"><span><HardDrive /></span><div><strong>到期文件自动删除</strong><p>附件、任务输入和生成产物统一保留 {data.retention_days} 天，系统按计划自动清理；运行中的任务会等到结束后再计算保留期限。</p></div><dl><div><dt>自动保留期限</dt><dd>{data.retention_days} 天</dd></div><div><dt>受生命周期管理</dt><dd>{formatStorageBytes(data.managed_bytes)}</dd></div></dl></section>
      <section className="storage-category-grid">{categoryCards.map(([label, value, note]) => {
        const share = data.managed_bytes > 0 ? Math.max(2, value / data.managed_bytes * 100) : 0;
        return <article key={label}><span>{label}</span><strong>{formatStorageBytes(value)}</strong><div className="storage-category-track"><i className="storage-category-fill" style={{ width: `${share}%` }} /></div><small>{note}</small></article>;
      })}</section>
      <section className="panel storage-user-panel"><header><div><span className="eyebrow">BY USER</span><h2>用户文件占用</h2></div><small>仅管理员可见</small></header>{data.users.length ? <div className="storage-user-list">{data.users.map((item, index) => <article key={item.user_id}><b>{String(index + 1).padStart(2, "0")}</b><span><strong>{item.display_name}</strong><small>{item.email}</small></span><em>{item.file_count} 个文件</em><strong>{formatStorageBytes(item.size_bytes)}</strong></article>)}</div> : <EmptyState icon={HardDrive} title="暂时没有用户文件" description="用户上传附件或任务生成产物后，占用会显示在这里。" />}</section>
    </>}
  </>;
}
