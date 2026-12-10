import { Link, Outlet, useLocation } from "@tanstack/react-router"
import { Activity, Boxes, ChevronRight, Layers3, Menu, Moon, Sun } from "lucide-react"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { parseIssueSearch } from "./demo-data"

function Brand({ onClick }: { onClick?: () => void }) {
  return (
    <Link to="/issues" className="brand" onClick={onClick}>
      <span className="brand-mark"><Activity size={19} aria-hidden="true" /></span>
      <span>Munin</span>
    </Link>
  )
}

function Navigation({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  const active = pathname !== "/components"
  return (
    <div className="sidebar-body">
      <div className="project-tile">
        <span className="project-icon"><Layers3 size={17} aria-hidden="true" /></span>
        <span><strong>ArkClash</strong><small>崩溃诊断</small></span>
      </div>
      <nav aria-label="主导航" className="side-nav">
        <Link to="/issues" className="nav-link" data-selected={active} onClick={onNavigate}>
          <Activity size={17} aria-hidden="true" />
          故障问题
        </Link>
        <Link to="/components" className="nav-link" data-selected={!active} onClick={onNavigate}>
          <Boxes size={17} aria-hidden="true" />
          组件规范
        </Link>
      </nav>
      <div className="workspace-state">
        <span className="workspace-dot" aria-hidden="true" />
        示例数据
      </div>
    </div>
  )
}

function initialTheme() {
  const saved = window.localStorage.getItem("munin-theme")
  if (saved === "dark" || saved === "light") return saved
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

export function AppShell() {
  const { pathname, search } = useLocation()
  const [theme, setTheme] = useState(initialTheme)
  const [menuOpen, setMenuOpen] = useState(false)
  const path = pathname.split("/")
  const issueId = path[2]
  const incidentId = path[4]
  const activeSearch = parseIssueSearch(search)

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark")
    window.localStorage.setItem("munin-theme", theme)
  }, [theme])

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Brand />
        <Navigation pathname={pathname} />
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="topbar-content">
            <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="mobile-menu-button" aria-label="打开导航">
                  <Menu aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="mobile-sidebar" aria-describedby={undefined}>
                <SheetTitle className="sr-only">主导航</SheetTitle>
                <Brand onClick={() => setMenuOpen(false)} />
                <Navigation pathname={pathname} onNavigate={() => setMenuOpen(false)} />
              </SheetContent>
            </Sheet>
            <nav className="breadcrumbs" aria-label="当前位置">
              <span className="breadcrumb-project">ArkClash</span>
              <ChevronRight size={13} aria-hidden="true" />
              {pathname === "/components" ? <strong>组件规范</strong> : (
                <>
                  {issueId ? <Link to="/issues" search={activeSearch}>故障问题</Link> : <strong>故障问题</strong>}
                  {issueId && <ChevronRight size={13} aria-hidden="true" />}
                  {issueId && incidentId ? (
                    <>
                      <Link to="/issues/$issueId" params={{ issueId }} search={activeSearch} className="mono">{issueId}</Link>
                      <ChevronRight size={13} aria-hidden="true" />
                      <strong className="mono breadcrumb-id">{incidentId}</strong>
                    </>
                  ) : issueId && <strong className="mono">{issueId}</strong>}
                </>
              )}
            </nav>
            <Button
              variant="ghost" size="icon" className="theme-button"
              aria-label={theme === "light" ? "切换到深色模式" : "切换到浅色模式"}
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            >
              {theme === "light" ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
            </Button>
          </div>
        </header>
        <main className="main-content" id="main-content"><Outlet key={pathname} /></main>
      </div>
    </div>
  )
}
