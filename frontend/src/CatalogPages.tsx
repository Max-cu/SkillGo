import {
  BookOpen, Boxes, ChevronRight, Download, Filter, Github, Heart, CircleHelp, ShieldCheck, Workflow,
} from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useGSAP } from "@gsap/react";
import { gsap } from "gsap";
import { api, apiBlob } from "./api";
import { useAuth } from "./auth";
import { categoryLabel, EmptyState, PublicHeader, SkillCard, skillTypeLabels, StatusBadge } from "./components";
import { Link, useNavigate, useParams } from "./router";
import type { Skill } from "./types";
import { useLoad } from "./useLoad";

gsap.registerPlugin(useGSAP);

function InteractiveSkillCore() {
  const [burstKey, setBurstKey] = useState(0);

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const y = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
    event.currentTarget.style.setProperty("--cube-rx", `${((0.5 - y) * 15).toFixed(2)}deg`);
    event.currentTarget.style.setProperty("--cube-ry", `${((x - 0.5) * 20).toFixed(2)}deg`);
  }

  function reset(event: ReactPointerEvent<HTMLDivElement>) {
    event.currentTarget.style.setProperty("--cube-rx", "-3deg");
    event.currentTarget.style.setProperty("--cube-ry", "4deg");
  }

  return <div className="hero-visual interactive-fluent-cube" onPointerMove={move} onPointerLeave={reset} onPointerCancel={reset}>
    <div className="cube-aurora cube-aurora-blue" />
    <div className="cube-aurora cube-aurora-violet" />
    <div className="cube-halo cube-halo-outer" />
    <div className="cube-halo cube-halo-inner" />
    <Link className="fluent-cube-scene" to="/app" aria-label="进入 SkillGo 工作台" title="进入工作台" onPointerEnter={() => setBurstKey((current) => current + 1)} onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) setBurstKey((current) => current + 1); }}>
      <div className={`fluent-cube-float ${burstKey ? "go-impact" : ""}`} key={`cube-${burstKey}`}>
        <div className="fluent-wire-cube">
          <div className="cube-face cube-face-front" />
          <div className="cube-face cube-face-back" />
          <div className="cube-face cube-face-right" />
          <div className="cube-face cube-face-left" />
          <div className="cube-face cube-face-top" />
          <div className="cube-face cube-face-bottom" />
          <div className="fluent-cube-core"><strong>Skill</strong><small>WORKFLOW CORE</small></div>
        </div>
      </div>
    </Link>
    <div className={`go-burst ${burstKey ? "active" : ""}`} key={`burst-${burstKey}`} aria-hidden="true">
      <span className="go-burst-word">GO</span>
      <i className="go-shock go-shock-one" />
      <i className="go-shock go-shock-two" />
      <span className="go-streaks">{Array.from({ length: 6 }, (_, index) => <i key={index} />)}</span>
      <span className="go-sparks">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>
    </div>
    <i className="cube-particle cube-particle-one" />
    <i className="cube-particle cube-particle-two" />
    <i className="cube-particle cube-particle-three" />
  </div>;
}

export function MarketplacePage() {
  const pageRef = useRef<HTMLDivElement>(null);
  const [category, setCategory] = useState("");
  const params = new URLSearchParams();
  if (category) params.set("category", category);
  const path = `/community/skills${params.size ? `?${params.toString()}` : ""}`;
  const { data: skills, loading } = useLoad<Skill[]>(path, []);

  useGSAP(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const entrance = gsap.timeline({ defaults: { duration: 0.48, ease: "power3.out" } });
    entrance
      .from(".public-header", { y: -12, autoAlpha: 0, duration: 0.36 }, 0)
      .from(".hero-copy h1 > span", { y: 28, autoAlpha: 0, stagger: 0.07 }, 0.08)
      .from(".hero-visual", { x: 24, scale: 0.985, autoAlpha: 0, duration: 0.68 }, 0.12)
      .from(".hero-capability-step", { y: 15, autoAlpha: 0, stagger: 0.06 }, 0.26)
      .from(".hero-description", { y: 12, autoAlpha: 0 }, 0.35);
    gsap.to(".market-ambient-orb-one", { x: 70, y: 34, scale: 1.08, duration: 13, repeat: -1, yoyo: true, ease: "sine.inOut" });
    gsap.to(".market-ambient-orb-two", { x: -54, y: -26, scale: 1.12, duration: 16, repeat: -1, yoyo: true, ease: "sine.inOut" });
  }, { scope: pageRef });

  useGSAP(() => {
    if (loading || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const cards = pageRef.current
      ? Array.from(pageRef.current.querySelectorAll<HTMLElement>(".market-section .skill-card"))
      : [];
    if (!cards.length) return;
    gsap.fromTo(cards, { y: 20, autoAlpha: 0 }, {
      y: 0,
      autoAlpha: 1,
      duration: 0.48,
      ease: "power2.out",
      stagger: 0.07,
      clearProps: "transform,opacity,visibility",
    });
  }, { scope: pageRef, dependencies: [loading, skills.length], revertOnUpdate: true });

  return (
    <div className="public-page home-marketplace" ref={pageRef}>
      <div className="market-ambient" aria-hidden="true"><i className="market-ambient-orb market-ambient-orb-one" /><i className="market-ambient-orb market-ambient-orb-two" /><i className="market-ambient-grid" /></div>
      <PublicHeader />
      <section className="hero">
        <div className="hero-copy">
          <h1><span>把好用的 Skill，</span><span><em>变成每个人</em>的能力。</span></h1>
          <div className="hero-capability-path" aria-label="SkillGo 核心能力">
            <article className="hero-capability-step"><span>01</span><div><strong>社区管理</strong><small>发布 · 审核 · 分享</small></div></article>
            <article className="hero-capability-step"><span>02</span><div><strong>独立运行</strong><small>每个任务一套沙箱</small></div></article>
            <article className="hero-capability-step"><span>03</span><div><strong>连接业务</strong><small>网页运行 · API 调用</small></div></article>
          </div>
          <p className="hero-description">发布封装好的 Skill 到社区，在独立沙箱中运行，并且支持外部 API 调用。</p>
        </div>
        <InteractiveSkillCore />
      </section>
      <section className="market-section">
        <div className="section-heading"><div><span className="eyebrow">COMMUNITY</span><h2>社区精选 Skill</h2></div><label className="filter-button"><Filter size={16} /><select aria-label="按分类筛选" value={category} onChange={(event) => setCategory(event.target.value)}><option value="">全部分类</option><option value="productivity">效率工具</option><option value="writing">内容写作</option><option value="document">文档处理</option><option value="development">研发工程</option><option value="data">数据分析</option><option value="other">其他</option></select></label></div>
        {loading ? <div className="card-grid loading-grid"><i /><i /><i /></div> : skills.length ? (
          <div className="card-grid">{skills.map((skill) => <SkillCard key={skill.id} skill={skill} />)}</div>
        ) : (
          <EmptyState icon={Boxes} title="社区正在等待第一个 Skill" description="登录后上传一个 Skill，提交审核并发布到社区。" action={<Link className="button primary" to="/register">成为首位创作者</Link>} />
        )}
      </section>
      <footer className="public-footer"><BrandFooter /><span>私有化 Skill 工作平台</span><div className="public-footer-tools"><details><summary aria-label="帮助与文档"><CircleHelp /></summary><div><a href="/api/docs"><BookOpen />API 文档</a></div></details><a href="https://github.com/Max-cu/SkillGo" target="_blank" rel="noreferrer" aria-label="在 GitHub 查看 SkillGo"><Github /></a></div></footer>
    </div>
  );
}

function BrandFooter() { return <strong className="footer-brand"><span><img src="/skillgo-logo.png" alt="" /></span> SkillGo</strong>; }

export function SkillDetailPage() {
  const { slug } = useParams();
  const { data: skill, setData, loading, error } = useLoad<Skill | null>(`/community/skills/${slug}`, null);
  const { user } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<"about" | "versions" | "permissions">("about");
  const [actionBusy, setActionBusy] = useState<"download" | "favorite" | "">("");
  const [actionMessage, setActionMessage] = useState("");
  if (loading) return <div className="public-page"><PublicHeader /><div className="detail-loading" /></div>;
  if (error || !skill) return <div className="public-page"><PublicHeader /><EmptyState title="没有找到这个 Skill" description="它可能仍是私有版本，或已被作者撤回。" /></div>;
  const currentSkill = skill;
  const version = currentSkill.versions?.[currentSkill.versions.length - 1];

  async function downloadPackage() {
    if (!user) { navigate("/login"); return; }
    if (!version) return;
    setActionBusy("download"); setActionMessage("");
    try {
      const blob = await apiBlob(`/skills/${currentSkill.id}/versions/${version.id}/download`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${currentSkill.slug}-${version.version}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setActionMessage("ZIP 已开始下载");
    } catch (reason) { setActionMessage(reason instanceof Error ? reason.message : "下载失败"); }
    finally { setActionBusy(""); }
  }

  async function favorite() {
    if (!user) { navigate("/login"); return; }
    setActionBusy("favorite"); setActionMessage("");
    try {
      const result = await api<{ message: string }>(`/skills/${currentSkill.id}/favorite`, { method: "POST" });
      if (result.message === "Skill saved") setData({ ...currentSkill, favorite_count: currentSkill.favorite_count + 1 });
      setActionMessage(result.message === "Skill saved" ? "已收藏到你的账号" : "你已经收藏过这个 Skill");
    } catch (reason) { setActionMessage(reason instanceof Error ? reason.message : "收藏失败"); }
    finally { setActionBusy(""); }
  }

  const permissionEntries = Object.entries(version?.requested_permissions || {});
  return <div className="public-page"><PublicHeader /><main className="skill-detail">
    <div className="detail-main">
      <div className="detail-breadcrumb"><Link to="/">Skill 市场</Link><ChevronRight size={15} /><span>{categoryLabel(skill.category)}</span></div>
      <div className="detail-title"><span className="skill-icon large"><Workflow /></span><div><span className="category-pill">{categoryLabel(skill.category)}</span><h1>{skill.name}</h1><p>{skill.summary}</p></div></div>
      <div className="detail-tabs" role="tablist" aria-label="Skill 详情"><button className={activeTab === "about" ? "active" : ""} aria-selected={activeTab === "about"} onClick={() => setActiveTab("about")}>说明</button><button className={activeTab === "versions" ? "active" : ""} aria-selected={activeTab === "versions"} onClick={() => setActiveTab("versions")}>版本 {skill.versions?.length || 0}</button><button className={activeTab === "permissions" ? "active" : ""} aria-selected={activeTab === "permissions"} onClick={() => setActiveTab("permissions")}>权限</button></div>
      {activeTab === "about" && <section className="readme"><h2>关于这个 Skill</h2><p>{skill.description || "作者暂未添加详细说明。"}</p><h3>执行能力</h3><p>该 Skill 的每次执行都会锁定版本和权限快照，并生成可追溯的运行记录。</p></section>}
      {activeTab === "versions" && <section className="public-version-list">{[...(skill.versions || [])].reverse().map((item) => <article key={item.id}><div><strong>v{item.version}</strong><span>{skillTypeLabels[item.skill_type]}</span></div><StatusBadge status={item.status} /><code>{item.package_sha256.slice(0, 16)}…</code><time>{new Date(item.created_at).toLocaleDateString("zh-CN")}</time></article>)}</section>}
      {activeTab === "permissions" && <section className="permission-panel"><div className="security-note"><ShieldCheck /><span>此版本声明的权限在发布前已记录并审核</span></div>{permissionEntries.length ? <dl>{permissionEntries.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{Array.isArray(value) ? value.length ? value.join("、") : "无" : JSON.stringify(value)}</dd></div>)}</dl> : <p>此版本未申请额外权限。</p>}</section>}
    </div>
    <aside className="install-card"><div className="install-version"><span>当前版本</span><strong>v{version?.version || skill.latest_version}</strong></div><button className="button primary full" disabled={Boolean(actionBusy)} onClick={downloadPackage}><Download size={17} />{actionBusy === "download" ? "正在准备下载…" : user ? "下载 Skill ZIP" : "登录后下载"}</button><button className="button secondary full favorite-action" disabled={Boolean(actionBusy)} onClick={favorite}><Heart size={17} />{actionBusy === "favorite" ? "正在收藏…" : "收藏 Skill"}</button>{actionMessage && <div className="inline-message" aria-live="polite">{actionMessage}</div>}<dl><div><dt>作者</dt><dd>{skill.owner_name}</dd></div><div><dt>类型</dt><dd>{version ? skillTypeLabels[version.skill_type] : "—"}</dd></div><div><dt>收藏</dt><dd>{skill.favorite_count}</dd></div><div><dt>状态</dt><dd><StatusBadge status={version?.status || skill.latest_status} /></dd></div></dl><div className="security-note"><ShieldCheck /><span>版本内容和权限声明可追溯，发布后不可替换</span></div></aside>
  </main></div>;
}
