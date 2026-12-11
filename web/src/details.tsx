import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { getRouteApi, Link } from "@tanstack/react-router"
import { ArrowLeft, ArrowRight, Check, Copy, Terminal } from "lucide-react"
import { useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  FaultBadge, LoadError, MissingPage, PageHeader, PendingPage, StackViewer, SymbolStatus,
} from "./diagnostic-components"
import {
  collectedEvidence, formatFrame, formatResolvedFrame, formatTime, incidentQuery, issueModule, issueQuery, issueTitle,
  processLabels, sourceLabels, type Evidence,
} from "./admin-data"

const issueRoute = getRouteApi("/issues/$issueId")
const incidentRoute = getRouteApi("/issues/$issueId/incidents/$incidentId")

export function IssuePage() {
  const { issueId } = issueRoute.useParams()
  const search = issueRoute.useSearch()
  const query = useInfiniteQuery(issueQuery(search.project ?? "arkclash", issueId))
  if (query.isPending) return <PendingPage />
  if (!query.data) return <LoadError retry={() => { void query.refetch() }} />
  const first = query.data.pages[0]
  if (first === null) return <MissingPage search={search} />
  const { issue, representativeId } = first
  const timeline = query.data.pages.flatMap((page) => page?.timeline ?? [])
  const module = issueModule(issue)
  const description = [module, processLabels[issue.process]].filter(Boolean).join(" · ")

  return (
    <div className="page">
      <Button variant="ghost" size="sm" asChild className="back-link">
        <Link to="/issues" search={search}><ArrowLeft aria-hidden="true" />返回问题列表</Link>
      </Button>
      <PageHeader title={issueTitle(issue)} description={description}
        meta={<><FaultBadge kind={issue.kind} /><code>{issue.id}</code></>} />
      <div className="detail-grid">
        <section className="panel detail-panel">
          <div className="detail-panel-heading"><h2>故障时间线</h2><p>{issue.count} 次故障 · UTC+8</p></div>
          <Table className="timeline-table">
            <TableHeader>
              <TableRow><TableHead scope="col">发生时间</TableHead><TableHead scope="col">故障编号</TableHead>
                <TableHead scope="col">版本</TableHead><TableHead scope="col" className="timeline-symbol">符号状态</TableHead>
                <TableHead scope="col" className="column-arrow"><span className="sr-only">详情</span></TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {timeline.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="mono">{formatTime(item.occurredAt)}</TableCell>
                  <TableCell>
                    <Link to="/issues/$issueId/incidents/$incidentId" params={{ issueId, incidentId: item.id }}
                      search={search} className="mono row-title" title={item.id} aria-label={item.id}>
                      {item.id.slice(0, 8)}…
                    </Link>
                  </TableCell>
                  <TableCell className="mono subtle">{item.version}</TableCell>
                  <TableCell className="timeline-symbol"><SymbolStatus status={item.symbolStatus} /></TableCell>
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
          {query.hasNextPage && <div className="table-footer">
            <span>已显示 {timeline.length} / {issue.count} 次</span>
            <Button variant="outline" size="sm" disabled={query.isFetchingNextPage}
              onClick={() => { void query.fetchNextPage() }}>
              {query.isFetchNextPageError ? "重试加载" : query.isFetchingNextPage ? "加载中…" : "加载更多"}
            </Button>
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
              <p><SymbolStatus status={first.symbolStatus} /></p>
            </div>
            <div className="representative-frame">
              <Terminal size={15} aria-hidden="true" /> <code>{issue.resolvedFrame ? formatResolvedFrame(issue.resolvedFrame)
                : issue.frame === null ? "未采集到堆栈帧" : formatFrame(issue.frame)}</code>
            </div>
            <div className="card-action">
              <Button asChild variant="ghost" size="sm">
                <Link to="/issues/$issueId/incidents/$incidentId" params={{ issueId, incidentId: representativeId }} search={search}>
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
  const query = useQuery(incidentQuery(search.project ?? "arkclash", issueId, incidentId))
  const [sourceId, setSourceId] = useState<string>()
  if (query.isPending) return <PendingPage />
  if (query.isError) return <LoadError retry={() => { void query.refetch() }} />
  if (query.data === null) return <MissingPage search={search} />
  const { incident, issue, evidence, reportCount } = query.data
  const current = evidence.find((item) => item.id === sourceId) ?? evidence[0]
  const stack = collectedEvidence(current)

  return (
    <div className="page">
      <Button variant="ghost" size="sm" asChild className="back-link">
        <Link to="/issues/$issueId" params={{ issueId: issue.id }} search={search}><ArrowLeft aria-hidden="true" />返回问题详情</Link>
      </Button>
      <PageHeader title="单次故障" description={issueTitle(issue)}
        meta={<><FaultBadge kind={current.kind} /><code>{incident.id}</code></>}
        actions={stack.frame.length > 0 && <CopyStack evidence={stack} key={current.id} />}
      />
      <div className="detail-grid">
        <section className="panel detail-panel evidence-panel">
          <div className="detail-panel-heading evidence-heading">
            <div><h2>堆栈证据</h2><p>{reportCount > evidence.length
              ? `显示 ${evidence.length} / ${reportCount} 份报告` : `${reportCount} 份报告 · 1 次故障`}</p></div>
            <SymbolStatus status={current.symbolStatus} />
          </div>
          {evidence.length > 1 && <div className="evidence-switch" role="group" aria-label="证据来源">
            {evidence.map((item) => (
              <Button key={item.id} variant="ghost" size="sm" aria-pressed={current.id === item.id}
                onClick={() => setSourceId(item.id)}>{sourceLabels[item.source]}</Button>
            ))}
          </div>}
          <StackViewer key={current.id} evidence={stack} ready={stack.stack.length > 0} />
        </section>
        <aside className="detail-aside">
          <section className="panel detail-panel">
            <div className="detail-panel-heading"><h2>运行环境</h2></div>
            <Facts>
              <Fact label="发生时间"><span className="mono">{formatTime(incident.occurredAt)}</span></Fact>
              <Fact label="采集来源">{sourceLabels[current.source]}</Fact>
              <Fact label="应用版本"><code>{current.build.app_version}</code></Fact>
              <Fact label="进程">{processLabels[current.process]}</Fact>
              <Fact label="架构"><code>{current.build.abi}</code></Fact>
              <Fact label="构建"><code>{current.build.release_id ?? "未记录"}</code></Fact>
              <Fact label="系统 API"><code>{current.build.os_api}</code></Fact>
              {current.signal && <Fact label="信号">
                <code>{current.signal.number} · code {current.signal.code}</code>
              </Fact>}
              <Fact label="报告编号"><code>{current.id}</code></Fact>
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
