import { useQuery } from "@tanstack/react-query"
import { getRouteApi, Link } from "@tanstack/react-router"
import {
  Activity, ArrowDown, ArrowDownUp, ArrowRight, CalendarDays, ChevronLeft,
  ChevronRight, Clock3, FilterX, Layers3, RefreshCw, Search,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { EmptyState, FaultBadge, LoadError, PageHeader } from "./diagnostic-components"
import {
  formatDay, formatTime, issueListQuery, issueModule, issueTitle, kindLabels, processLabels, projectLabels,
  type FaultKind, type IssueSearch, type Process, type Project,
} from "./admin-data"

const route = getRouteApi("/issues")
const kinds = Object.entries(kindLabels)

export function IssuesPage() {
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const query = useQuery(issueListQuery(search))
  const data = query.data
  const range = search.range ?? 7
  const project = search.project ?? "arkclash"
  const versions = Array.from(new Set([...(data?.versions ?? []), ...(search.version ? [search.version] : [])]))
  const hasCursor = Boolean(search.after || search.before)
  const hasFilters = Boolean(search.q || search.kind || search.version || search.process)
  const recent = search.sort === "recent"

  function adjust(patch: IssueSearch, replace = false) {
    void navigate({ search: (previous) => ({ ...previous, after: undefined, before: undefined, ...patch }), replace, viewTransition: false })
  }

  function clearFilters() {
    adjust({ q: undefined, kind: undefined, version: undefined, process: undefined })
  }

  return (
    <div className="page issues-page">
      <PageHeader title="故障问题" description="查看 ArkClash 收到的故障、重复问题和堆栈证据。"
        actions={
          <>
            <Select value={project} onValueChange={(value) => {
              void navigate({ search: { project: value as Project, range: search.range } })
            }}>
              <SelectTrigger aria-label="项目"><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(projectLabels).map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={String(range)} onValueChange={(value) => adjust({ range: Number(value) as IssueSearch["range"] })}>
              <SelectTrigger aria-label="统计时间" className="range-select">
                <CalendarDays size={16} aria-hidden="true" /><SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="7">过去 7 天</SelectItem>
                <SelectItem value="3">过去 3 天</SelectItem>
                <SelectItem value="1">最近 1 天</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="icon" className="refresh-button" aria-label="刷新故障数据"
              disabled={query.isFetching} onClick={() => { void query.refetch() }}>
              <RefreshCw className={query.isFetching ? "refreshing" : undefined} aria-hidden="true" />
            </Button>
          </>
        }
      />
      {query.isError && !data && <LoadError retry={() => { void query.refetch() }} />}
      {data ? (
        <div className="overview-grid">
          <section className="panel summary-panel" aria-label="故障统计">
            <div className="summary-caption"><Activity size={16} aria-hidden="true" />收到的故障</div>
            <div className="summary-number mono">{data.total}</div>
            <p>按故障实例计数</p>
            <div className="summary-breakdown">
              <div><span><Layers3 size={14} aria-hidden="true" />问题分组</span><strong className="mono">{data.groupCount}</strong></div>
              <div><span><Clock3 size={14} aria-hidden="true" />未符号化</span><strong className="mono">{data.total}</strong></div>
            </div>
          </section>
          <TrendChart trend={data.trend} />
        </div>
      ) : !query.isError && (
        <div className="overview-grid" aria-label="加载故障统计" aria-busy="true">
          <Skeleton className="overview-skeleton" /><Skeleton className="overview-skeleton" />
        </div>
      )}
      <section className="panel issue-panel" aria-labelledby="issue-list-title" aria-busy={query.isFetching}>
        <div className="issue-tools">
          <div className="section-heading">
            <h2 id="issue-list-title">问题列表</h2>
            {data && <span>{data.groupCount} 个分组</span>}
          </div>
          <div className="filters">
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <Input aria-label="搜索问题" placeholder="搜索问题、模块或编号" value={search.q ?? ""}
                onChange={(event) => adjust({ q: event.currentTarget.value || undefined }, true)} />
            </label>
            <Select value={search.kind ?? "all"} onValueChange={(value) => adjust({ kind: value === "all" ? undefined : value as FaultKind })}>
              <SelectTrigger aria-label="故障类型"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部类型</SelectItem>
                {kinds.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={search.version ?? "all"} onValueChange={(value) => adjust({ version: value === "all" ? undefined : value })}>
              <SelectTrigger aria-label="应用版本"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部版本</SelectItem>
                {versions.map((version) => <SelectItem key={version} value={version}>{version}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={search.process ?? "all"} onValueChange={(value) => adjust({ process: value === "all" ? undefined : value as Process })}>
              <SelectTrigger aria-label="进程"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部进程</SelectItem>
                {Object.entries(processLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
            {hasFilters && <Button variant="ghost" size="icon" aria-label="清除筛选" onClick={clearFilters}>
              <FilterX aria-hidden="true" />
            </Button>}
          </div>
        </div>
        {data && data.rows.length > 0 && (
          <>
            <Table className="issue-table">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">问题</TableHead>
                  <TableHead scope="col">类型</TableHead>
                  <TableHead scope="col" className="column-version">影响版本</TableHead>
                  <TableHead scope="col" className="column-count" aria-sort={recent ? "none" : "descending"}>
                    <button className="sort-button" type="button" onClick={() => adjust({ sort: undefined })}>
                      次数 {recent ? <ArrowDownUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />}
                    </button>
                  </TableHead>
                  <TableHead scope="col" className="column-timestamp" aria-sort={recent ? "descending" : "none"}>
                    <button className="sort-button" type="button" onClick={() => adjust({ sort: "recent" })}>
                      最后发生 {recent ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowDownUp size={12} aria-hidden="true" />}
                    </button>
                  </TableHead>
                  <TableHead scope="col" className="column-arrow"><span className="sr-only">详情</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((issue) => (
                  <TableRow key={issue.id}>
                    <TableCell className="issue-name-cell">
                      <Link to="/issues/$issueId" params={{ issueId: issue.id }} search={search} className="row-title">{issueTitle(issue)}</Link>
                      <div className="row-secondary"><code>{issue.id}</code>
                        {issueModule(issue) && <><span aria-hidden="true">·</span><code>{issueModule(issue)}</code></>}</div>
                    </TableCell>
                    <TableCell><FaultBadge kind={issue.kind} /></TableCell>
                    <TableCell className="column-version"><span className="mono version-chip">{issue.versions[0]}</span>
                      {issue.versions.length > 1 && <span className="more-versions" title={issue.versions.slice(1).join("、")}>+{issue.versions.length - 1}</span>}
                    </TableCell>
                    <TableCell className="column-count mono count-cell">{issue.count}</TableCell>
                    <TableCell className="column-timestamp mono subtle">{formatTime(issue.lastSeen)}</TableCell>
                    <TableCell className="column-arrow">
                      <Link to="/issues/$issueId" params={{ issueId: issue.id }} search={search} className="row-arrow" aria-label={`查看 ${issue.id}`} tabIndex={-1}>
                        <ArrowRight size={15} aria-hidden="true" />
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="table-footer">
              <span>{data.rows.length} 个问题 · 共 {data.groupCount} 个</span>
              <div className="pagination" aria-label="分页">
                <Button variant="outline" size="icon-sm" aria-label="上一页" disabled={!data.previousCursor || query.isPlaceholderData}
                  onClick={() => adjust({ before: data.previousCursor ?? undefined })}><ChevronLeft aria-hidden="true" /></Button>
                <Button variant="outline" size="icon-sm" aria-label="下一页" disabled={!data.nextCursor || query.isPlaceholderData}
                  onClick={() => adjust({ after: data.nextCursor ?? undefined })}><ChevronRight aria-hidden="true" /></Button>
              </div>
            </div>
          </>
        )}
        {data?.rows.length === 0 && <EmptyState
          title={hasCursor || hasFilters ? "没有匹配的问题" : "这段时间没有收到故障"}
          description={hasCursor ? "返回第一页查看当前的问题。" : "试试调整时间范围或筛选。"}
          action={hasCursor ? <Button variant="outline" onClick={() => adjust({})}>返回第一页</Button>
            : hasFilters ? <Button variant="outline" onClick={clearFilters}>清除筛选</Button> : undefined} />}
        {!data && !query.isError && <div className="table-skeleton" aria-label="加载问题列表">
          {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} />)}
        </div>}
      </section>
    </div>
  )
}

function TrendChart({ trend }: { trend: { day: number; count: number }[] }) {
  const top = Math.max(10, Math.ceil(Math.max(...trend.map((point) => point.count)) / 10) * 10)
  const first = formatDay(trend[0].day)
  const days = trend.length === 1 ? first : `${first} – ${formatDay(trend[trend.length - 1].day)}`
  return (
    <figure className="panel trend-panel">
      <figcaption className="trend-heading">
        <div><h2>故障趋势</h2><p>{days} · UTC+8</p></div>
        <span className="series-key"><i aria-hidden="true" />故障次数</span>
      </figcaption>
      <div role="img" className="trend-chart"
        aria-label={trend.map((item) => `${formatDay(item.day)} ${item.count} 次故障`).join("，")}>
        <div className="chart-axis mono" aria-hidden="true"><span>{top}</span><span>{top / 2}</span><span>0</span></div>
        <div className="chart-content" aria-hidden="true">
          <div className="chart-grid"><i /><i /><i /></div>
          <div className="chart-bars">
            {trend.map((item, index) => <div className="chart-column" key={item.day} title={`${formatDay(item.day)} · ${item.count} 次`}>
              <div className="chart-bar" data-last={index === trend.length - 1}
                style={{ height: `${item.count / top * 100}%`, animationDelay: `${index * 22}ms` }}>
                <span className="chart-count mono">{item.count}</span>
              </div>
              <span className="chart-label mono">{formatDay(item.day)}</span>
            </div>)}
          </div>
        </div>
      </div>
    </figure>
  )
}
