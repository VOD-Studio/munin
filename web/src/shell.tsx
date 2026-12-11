import { Link, Outlet, useLocation, useMatches } from "@tanstack/react-router"
import { Activity, Boxes, ChevronRight, Layers3, Menu } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { parseIssueSearch, projectLabels, type Project } from "./admin-data"
import { ThemeToggle } from "./theme-toggle"

function Brand({ project, onClick }: { project: Project; onClick?: () => void }) {
  return (
    <Link to="/issues" search={{ project }} className="brand" onClick={onClick}>
      <span className="brand-mark"><Activity size={19} aria-hidden="true" /></span>
      <span>Munin</span>
    </Link>
  )
}

function Navigation({ pathname, project, onNavigate }: {
  pathname: string
  project: Project
  onNavigate?: () => void
}) {
  const active = pathname !== "/components"
  return (
    <div className="sidebar-body">
      <div className="project-tile">
        <span className="project-icon"><Layers3 size={17} aria-hidden="true" /></span>
        <span><strong>ArkClash</strong><small>{projectLabels[project]}</small></span>
      </div>
      <nav aria-label="主导航" className="side-nav">
        <Link to="/issues" search={{ project }} className="nav-link" data-selected={active} onClick={onNavigate}>
          <Activity size={17} aria-hidden="true" />
          故障问题
        </Link>
        <Link to="/components" className="nav-link" data-selected={!active} onClick={onNavigate}>
          <Boxes size={17} aria-hidden="true" />
          组件规范
        </Link>
      </nav>
    </div>
  )
}

export function AppShell() {
  const { pathname, search } = useLocation()
  const isLogin = useMatches({ select: (matches) => matches.some((match) => match.routeId === "/login") })
  const [menuOpen, setMenuOpen] = useState(false)

  if (isLogin) return <Outlet />

  const path = pathname.split("/")
  const issueId = path[2]
  const incidentId = path[4]
  const activeSearch = parseIssueSearch(search)
  const project = activeSearch.project ?? "arkclash"

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Brand project={project} />
        <Navigation pathname={pathname} project={project} />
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
                <Brand project={project} onClick={() => setMenuOpen(false)} />
                <Navigation pathname={pathname} project={project} onNavigate={() => setMenuOpen(false)} />
              </SheetContent>
            </Sheet>
            <nav className="breadcrumbs" aria-label="当前位置">
              <span className="breadcrumb-project">{project === "arkclash-test" ? "ArkClash 测试" : "ArkClash"}</span>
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
            <ThemeToggle />
          </div>
        </header>
        <main className="main-content" id="main-content"><Outlet key={pathname} /></main>
      </div>
    </div>
  )
}
