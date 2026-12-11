import { Link, useNavigate } from "@tanstack/react-router"
import { Activity, ArrowRight, CircleAlert, Eye, EyeOff, LoaderCircle, LockKeyhole, ShieldCheck, UserRound } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ThemeToggle } from "./theme-toggle"
import "./login.css"

const previewAccount = { username: "preview", password: "munin-preview" }
const fieldErrors = {
  username: "请输入账号。",
  password: "请输入密码。",
  credentials: "账号或密码不正确。",
}
const dailyFaults = [["周一", 8], ["周二", 12], ["周三", 21], ["周四", 15], ["周五", 34], ["周六", 22], ["周日", 16]] as const
const faultTotal = dailyFaults.reduce((total, [, count]) => total + count, 0)
const highestCount = Math.max(...dailyFaults.map(([, count]) => count))

function LoginOverview() {
  return (
    <aside className="login-overview" aria-labelledby="login-overview-title">
      <div className="login-overview-copy">
        <h2 id="login-overview-title">ArkClash 崩溃诊断</h2>
        <p>汇总故障报告，查看受影响版本与符号化堆栈。</p>
      </div>
      <figure className="login-chart">
        <figcaption className="login-chart-caption">
          <div><strong>近 7 天故障趋势</strong><small>示例数据</small></div>
          <span className="login-chart-total"><strong>{faultTotal}</strong> 次故障</span>
        </figcaption>
        <ol className="login-chart-bars" aria-label="每日故障次数">
          {dailyFaults.map(([day, count]) => (
            <li key={day} aria-label={`${day} ${count} 次`}>
              <span className="login-chart-track" aria-hidden="true">
                <span className="login-chart-bar" data-peak={count === highestCount} style={{ height: `${count / highestCount * 88}%` }} />
              </span>
              <span aria-hidden="true">{day}</span>
            </li>
          ))}
        </ol>
      </figure>
    </aside>
  )
}

export function LoginPage() {
  const navigate = useNavigate()
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<keyof typeof fieldErrors | null>(null)
  const [pending, setPending] = useState(false)
  const usernameInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const submitButton = useRef<HTMLButtonElement>(null)
  const submitTimer = useRef<number>(null)

  useEffect(() => () => window.clearTimeout(submitTimer.current ?? undefined), [])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return

    const account = username.trim()
    if (!account) {
      setError("username")
      usernameInput.current?.focus()
      return
    }
    if (!password) {
      setError("password")
      passwordInput.current?.focus()
      return
    }

    setError(null)
    setPending(true)
    submitTimer.current = window.setTimeout(() => {
      setPending(false)
      if (account === previewAccount.username && password === previewAccount.password) {
        void navigate({ to: "/issues", replace: true })
        return
      }
      setError("credentials")
      passwordInput.current?.focus()
    }, 280)
  }

  function fillPreviewAccount() {
    setUsername(previewAccount.username)
    setPassword(previewAccount.password)
    setError(null)
    submitButton.current?.focus()
  }

  const usernameInvalid = error === "username" || error === "credentials"
  const passwordInvalid = error === "password" || error === "credentials"

  return (
    <div className="login-screen">
      <header className="login-topbar">
        <div className="brand login-brand">
          <span className="brand-mark"><Activity size={19} aria-hidden="true" /></span>
          <span>Munin</span>
        </div>
        <div className="login-topbar-actions">
          <Link to="/components" className="login-guide-link">组件规范</Link>
          <ThemeToggle />
        </div>
      </header>
      <main className="login-main" aria-labelledby="login-title">
        <div className="login-card">
          <LoginOverview />
          <section className="login-panel">
            <div className="login-panel-content">
              <div className="login-heading">
                <span className="login-signin-icon"><ShieldCheck size={22} aria-hidden="true" /></span>
                <h1 id="login-title">登录后台</h1>
                <p>进入 ArkClash 崩溃诊断工作区。</p>
              </div>
              <form className="login-form" onSubmit={submit} autoComplete="off" method="post" noValidate aria-busy={pending}>
                <div className="login-field">
                  <label htmlFor="login-username">账号</label>
                  <div className="login-input-wrap">
                    <UserRound size={17} aria-hidden="true" />
                    <Input id="login-username" ref={usernameInput} value={username} required readOnly={pending}
                      autoCapitalize="none" spellCheck={false} aria-invalid={usernameInvalid}
                      aria-describedby={usernameInvalid ? "login-error" : undefined}
                      onChange={(event) => { setUsername(event.target.value); setError(null) }} />
                  </div>
                </div>
                <div className="login-field">
                  <label htmlFor="login-password">密码</label>
                  <div className="login-input-wrap login-password-wrap">
                    <LockKeyhole size={17} aria-hidden="true" />
                    <Input id="login-password" ref={passwordInput} type={showPassword ? "text" : "password"}
                      value={password} required readOnly={pending} spellCheck={false} autoCapitalize="none"
                      aria-invalid={passwordInvalid} aria-describedby={passwordInvalid ? "login-error" : undefined}
                      onChange={(event) => { setPassword(event.target.value); setError(null) }} />
                    <Button type="button" variant="ghost" size="icon" className="login-password-toggle"
                      aria-label={showPassword ? "隐藏密码" : "显示密码"} aria-controls="login-password"
                      onClick={() => setShowPassword(!showPassword)}>
                      {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    </Button>
                  </div>
                </div>
                {error && <p className="login-error" id="login-error" role="alert">
                  <CircleAlert size={16} aria-hidden="true" />{fieldErrors[error]}
                </p>}
                <Button type="submit" ref={submitButton} className="login-submit" disabled={pending}>
                  {pending ? <>登录中<LoaderCircle className="login-spinner" aria-hidden="true" /></> : <>登录<ArrowRight aria-hidden="true" /></>}
                </Button>
              </form>
              <span className="sr-only" role="status">{pending ? "正在验证演示凭据。" : ""}</span>
              <div className="login-preview">
                <span>登录预览</span>
                <Button type="button" variant="link" disabled={pending} onClick={fillPreviewAccount}>填入演示凭据</Button>
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  )
}
