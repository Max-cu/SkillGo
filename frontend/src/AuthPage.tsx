import { ArrowLeft, ArrowRight, ShieldCheck } from "lucide-react";
import { FormEvent, useState } from "react";
import { useAuth } from "./auth";
import { Link, Navigate, useNavigate } from "./router";

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const { user, login, register } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingAdmin, setPendingAdmin] = useState("");
  if (user) return <Navigate to="/app" replace />;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    const form = new FormData(event.currentTarget);
    try {
      if (mode === "login") {
        await login(String(form.get("email")), String(form.get("password")));
        navigate("/app");
      } else {
        const identity = form.get("identity") === "admin" ? "admin" : "member";
        const result = await register(String(form.get("email")), String(form.get("display_name")), String(form.get("password")), identity);
        if (result.status === "pending_approval") setPendingAdmin(result.user.email);
        else navigate("/app");
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "操作失败"); }
    finally { setBusy(false); }
  }
  return <div className="auth-page">
    <div className="auth-aside">
      <div className="auth-entry">
        <Link to="/" className="auth-brand"><span><img src="/skillgo-logo.png" alt="" /></span>SkillGo</Link>
        <Link to="/" className="auth-return"><ArrowLeft />返回 Skill 市场</Link>
      </div>
      <div><span className="eyebrow">SKILL WORKFLOW PLATFORM</span><h1>{mode === "login" ? <>欢迎回来，<br /><span className="auth-title-nowrap">继续创造。</span></> : "把你的方法，变成可复用的 Skill。"}</h1><p>上传、分享、运行，并将完整流程发布为 API。</p></div>
      <div className="auth-proof"><ShieldCheck /><span>三级权限 · 版本审核 · 完整审计</span></div>
    </div>
    <div className="auth-form-wrap">{pendingAdmin ? <section className="registration-pending" aria-live="polite"><span><ShieldCheck /></span><div><span className="eyebrow">APPLICATION RECEIVED</span><h2>管理员申请已提交</h2><p><strong>{pendingAdmin}</strong> 已进入审核队列。超级管理员通过后，你就可以使用这个邮箱登录。</p></div><Link className="button primary full" to="/login">返回登录<ArrowRight size={17} /></Link><Link className="text-link" to="/">先看看 Skill 市场</Link></section> : <form className="auth-form" onSubmit={submit}><div><span className="eyebrow">{mode === "login" ? "SIGN IN" : "GET STARTED"}</span><h2>{mode === "login" ? "登录 SkillGo" : "创建账号"}</h2><p>{mode === "login" ? "使用你的平台账号进入工作台。" : "选择加入身份；成员立即可用，管理员需要审核。"}</p></div>{mode === "register" && <><label>显示名称<input name="display_name" minLength={2} required placeholder="你的名字或团队名" /></label><fieldset className="identity-picker"><legend>身份</legend><label><input type="radio" name="identity" value="member" defaultChecked /><span><strong>成员</strong><small>注册后直接进入工作台</small></span></label><label><input type="radio" name="identity" value="admin" /><span><strong>管理员</strong><small>提交后等待超级管理员审核</small></span></label></fieldset></>}<label>邮箱<input name="email" type="email" required placeholder="name@example.com" /></label><label>密码<input name="password" type="password" minLength={10} required placeholder="至少 10 个字符" /></label>{error && <div className="form-error">{error}</div>}<button className="button primary full" disabled={busy}>{busy ? "请稍候…" : mode === "login" ? "登录" : "创建账号"}<ArrowRight size={17} /></button><p className="form-switch">{mode === "login" ? "还没有账号？" : "已经有账号？"}<Link to={mode === "login" ? "/register" : "/login"}>{mode === "login" ? "立即注册" : "返回登录"}</Link></p></form>}</div>
  </div>;
}
