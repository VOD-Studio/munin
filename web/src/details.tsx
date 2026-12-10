import { useQuery } from "@tanstack/react-query"
import { getRouteApi, Link } from "@tanstack/react-router"
import { ArrowLeft, ArrowRight, Check, Copy, Terminal } from "lucide-react"
import { useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  FaultBadge, LoadError, MissingPage, PageHeader, PendingPage, StackViewer, SymbolStatus,
} from "./diagnostic-components"
import {
  formatTime, incidentQuery, issueQuery, type Evidence,
} from "./demo-data"

const issueRoute = getRouteApi("/issues/$issueId")
const incidentRoute = getRouteApi("/issues/$issueId/incidents/$incidentId")
const timelinePageSize = 8

export function IssuePage() {
  const { issueId } = issueRoute.useParams()
  const search = issueRoute.useSearch()
  const query = useQuery(issueQuery(issueId))
  const [page, setPage] = useState(1)
  if (query.isPending) return <PendingPage />
  if (query.isError) return <LoadError retry={() => { void query.refetch() }} />
  if (query.data === null) return <MissingPage />
  const { issue, timeline } = query.data
  const representative = timeline.find((item) => item.symbolized) ?? timeline[0]
  const visible = timeline.slice(0, page * timelinePageSize)

  return (
    <div className="page">
      <Button variant="ghost" size="sm" asChild className="back-link">
        <Link to="/issues" search={search}><ArrowLeft aria-hidden="true" />返回问题列表</Link>
      </Button>
      <PageHeader title={issue.title} description={`${issue.module} · ${issue.process === "vpn" ? "VPN 进程" : "UI 进程"}`}
        meta={<><FaultBadge kind={issue.kind} /><code>{issue.id}</code></>} />
      <div className="detail-grid">
        <section className="panel detail-panel">
          <div className="detail-panel-heading"><h2>故障时间线</h2><p>{timeline.length} 次故障 · UTC+8</p></div>
          <Table className="timeline-table">
            <TableHeader>
              <TableRow><TableHead scope="col">发生时间</TableHead><TableHead scope="col">故障编号</TableHead>
                <TableHead scope="col">版本</TableHead><TableHead scope="col" className="timeline-symbol">符号状态</TableHead>
                <TableHead scope="col" className="column-arrow"><span className="sr-only">详情</span></TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="mono">{formatTime(item.occurredAt)}</TableCell>
                  <TableCell>
                    <Link to="/issues/$issueId/incidents/$incidentId" params={{ issueId, incidentId: item.id }}
                      search={search} className="mono row-title">{item.id}</Link>
                  </TableCell>
                  <TableCell className="mono subtle">{item.version}</TableCell>
                  <TableCell className="timeline-symbol"><SymbolStatus ready={item.symbolized} /></TableCell>
                  <TableCell className="column-arrow">
                    <Link to="/issues/$issueId/incidents/$incidentId" params={{ issueId, incidentId: item.id }}
                      search={search} className="row-arrow" aria-label={`查看 ${item.id}`} tabIndex={-1}>
                      <ArrowRight size={15} aria-hidden="true" />
                    </Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {visible.length < timeline.length && <div className="table-footer">
            <span>已显示 {visible.length} / {timeline.length} 次</span>
            <Button variant="outline" size="sm" onClick={() => setPage(page + 1)}>加载更多</Button>
          </div>}
        </section>
        <div className="detail-aside">
          <section className="panel detail-panel">
            <div className="detail-panel-heading"><h2>问题摘要</h2></div>
            <Facts>
              <Fact label="故障次数"><span className="mono">{issue.count}</span></Fact>
              <Fact label="首次发生"><span className="mono">{formatTime(issue.firstSeen)}</span></Fact>
              <Fact label="最后发生"><span className="mono">{formatTime(issue.lastSeen)}</span></Fact>
              <Fact label="影响版本"><span className="mono">{issue.versions.join(" · ")}</span></Fact>
            </Facts>
          </section>
          <section className="panel detail-panel">
            <div className="detail-panel-heading"><h2>代表堆栈</h2>
              <p><SymbolStatus ready={representative.symbolized} /></p>
            </div>
            <div className="representative-frame">
              <Terminal size={15} aria-hidden="true" /> <code>{issue.frame}</code>
            </div>
            <div className="card-action">
              <Button asChild variant="ghost" size="sm">
                <Link to="/issues/$issueId/incidents/$incidentId" params={{ issueId, incidentId: representative.id }} search={search}>
                  查看单次故障 <ArrowRight aria-hidden="true" />
                </Link>
              </Button>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

export function IncidentPage() {
  const { issueId, incidentId } = incidentRoute.useParams()
  const search = incidentRoute.useSearch()
  const query = useQuery(incidentQuery(issueId, incidentId))
  const [sourceIndex, setSourceIndex] = useState(0)
  if (query.isPending) return <PendingPage />
  if (query.isError) return <LoadError retry={() => { void query.refetch() }} />
  if (query.data === null) return <MissingPage />
  const { incident, issue, evidence } = query.data
  const current = evidence[sourceIndex]

  return (
    <div className="page">
      <Button variant="ghost" size="sm" asChild className="back-link">
        <Link to="/issues/$issueId" params={{ issueId }} search={search}><ArrowLeft aria-hidden="true" />返回问题详情</Link>
      </Button>
      <PageHeader title="单次故障" description={issue.title}
        meta={<><FaultBadge kind={issue.kind} /><code>{incident.id}</code></>}
        actions={<CopyStack evidence={current} key={current.source} />}
      />
      <div className="detail-grid">
        <section className="panel detail-panel evidence-panel">
          <div className="detail-panel-heading evidence-heading">
            <div><h2>堆栈证据</h2><p>{evidence.length} 个来源 · 1 次故障</p></div>
            <SymbolStatus ready={incident.symbolized} />
          </div>
          {evidence.length > 1 && <div className="evidence-switch" role="group" aria-label="证据来源">
            {evidence.map((item, index) => (
              <Button key={item.source} variant="ghost" size="sm" aria-pressed={sourceIndex === index}
                onClick={() => setSourceIndex(index)}>{item.source}</Button>
            ))}
          </div>}
          <StackViewer key={current.source} evidence={current} ready={incident.symbolized} />
        </section>
        <aside className="detail-aside">
          <section className="panel detail-panel">
            <div className="detail-panel-heading"><h2>运行环境</h2></div>
            <Facts>
              <Fact label="发生时间"><span className="mono">{formatTime(incident.occurredAt)}</span></Fact>
              <Fact label="应用版本"><code>{incident.version}</code></Fact>
              <Fact label="进程">{issue.process === "vpn" ? "VPN" : "UI"}</Fact>
              <Fact label="架构"><code>arm64-v8a</code></Fact>
              <Fact label="构建"><code>{incident.buildId}</code></Fact>
            </Facts>
          </section>
        </aside>
      </div>
    </div>
  )
}

function CopyStack({ evidence }: { evidence: Evidence }) {
  const [status, setStatus] = useState<"idle" | "success" | "error">("idle")

  async function copy() {
    try {
      await navigator.clipboard.writeText(evidence.frame.join("\n"))
      setStatus("success")
    } catch {
      setStatus("error")
    }
  }

  return (
    <div className="copy-action">
      <Button variant="outline" onClick={() => { void copy() }}>
        {status === "success" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {status === "success" ? "已复制" : "复制采集堆栈"}
      </Button>
      <span role="status" className={status === "error" ? "copy-error" : "sr-only"}>
        {status === "error" ? "复制失败，请手动选择堆栈文本。" : status === "success" ? "已复制采集堆栈。" : ""}
      </span>
    </div>
  )
}

function Facts({ children }: { children: ReactNode }) {
  return <dl className="facts">{children}</dl>
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="fact"><dt>{label}</dt><dd>{children}</dd></div>
}
