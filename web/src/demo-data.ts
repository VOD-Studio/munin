import { keepPreviousData, queryOptions } from "@tanstack/react-query"

export const kindLabels = {
  go_panic: "Go panic",
  native_crash: "Native 崩溃",
  arkts_crash: "ArkTS 崩溃",
  app_freeze: "应用冻屏",
} as const

export type FaultKind = keyof typeof kindLabels
export type Process = "vpn" | "ui"
type Range = 1 | 3 | 7
type Sort = "count" | "recent"

export type IssueSearch = {
  q?: string
  kind?: FaultKind
  version?: string
  process?: Process
  range?: Range
  sort?: Sort
  page?: number
}

type Issue = {
  id: string
  title: string
  module: string
  kind: FaultKind
  process: Process
  days: number[]
  frame: string
}

export type Incident = {
  id: string
  issueId: string
  occurredAt: number
  day: number
  version: string
  buildId: string
  symbolized: boolean
}

export type IssueRow = Issue & {
  count: number
  firstSeen: number
  lastSeen: number
  versions: string[]
}

const dayMs = 86_400_000
const firstDay = Date.UTC(2026, 11, 4)
const dayCount = 7
const pageSize = 7
export const versions = ["0.7.0", "0.6.9", "0.6.8"] as const

const issues: Issue[] = [
  { id: "ARK-1042", title: "配置切换时内核崩溃", module: "libclash.so", kind: "go_panic", process: "vpn", days: [5, 10, 7, 16, 13, 19, 23], frame: "tunnel.(*Tunnel).ApplyConfig" },
  { id: "ARK-1038", title: "VPN 恢复时发生段错误", module: "libarkclash.so", kind: "native_crash", process: "vpn", days: [2, 4, 3, 7, 8, 9, 11], frame: "vpn::ResumeTunnel" },
  { id: "ARK-1031", title: "订阅列表读取空状态", module: "SubscriptionPage.ets", kind: "arkts_crash", process: "ui", days: [2, 2, 5, 4, 6, 7, 8], frame: "SubscriptionPage.applySnapshot" },
  { id: "ARK-1027", title: "日志视图长时间未响应", module: "LogsPage.ets", kind: "app_freeze", process: "ui", days: [3, 1, 3, 4, 2, 4, 5], frame: "LogsPage.updateVisibleRecords" },
  { id: "ARK-1019", title: "网络切换时任务队列异常", module: "libclash.so", kind: "go_panic", process: "vpn", days: [1, 2, 1, 3, 3, 4, 3], frame: "scheduler.(*Queue).Drain" },
  { id: "ARK-1013", title: "关闭隧道时原生桥接退出", module: "libarkclash.so", kind: "native_crash", process: "vpn", days: [1, 1, 2, 2, 2, 2, 3], frame: "vpn::CloseBridge" },
  { id: "ARK-1008", title: "代理分组视图状态失效", module: "ProxyGroupPage.ets", kind: "arkts_crash", process: "ui", days: [1, 2, 1, 1, 2, 1, 1], frame: "ProxyGroupPage.resolveSelection" },
  { id: "ARK-1004", title: "设置首屏渲染超时", module: "GeneralPage.ets", kind: "app_freeze", process: "ui", days: [1, 1, 0, 1, 1, 1, 2], frame: "GeneralPage.loadSettings" },
  { id: "ARK-1001", title: "读取节点编码时解析异常", module: "libclash.so", kind: "go_panic", process: "vpn", days: [0, 1, 1, 1, 1, 1, 1], frame: "adapter.decodeNode" },
]

const incidents: Incident[] = issues.flatMap((issue, issueIndex) =>
  issue.days.flatMap((count, dayIndex) =>
    Array.from({ length: count }, (_, index) => {
      const day = firstDay + dayIndex * dayMs
      const version = versions[(issueIndex + dayIndex + index % 5) % versions.length]
      return {
        id: `F-${issue.id.slice(4)}-${dayIndex + 4}-${String(index + 1).padStart(2, "0")}`,
        issueId: issue.id,
        occurredAt: day + (1 + (index * 3 + issueIndex) % 14) * 3_600_000 + (index * 7 % 60) * 60_000,
        day,
        version,
        buildId: `arkclash-${version}-arm64-${(issueIndex + 174).toString(16)}`,
        symbolized: (issueIndex * 3 + dayIndex + index) % 7 !== 1,
      }
    }),
  ),
)

export function parseIssueSearch(input: Record<string, unknown>): IssueSearch {
  const { q, kind, version, process, range, sort, page } = input
  return {
    q: typeof q === "string" && q !== "" ? q.slice(0, 120) : undefined,
    kind: typeof kind === "string" && Object.hasOwn(kindLabels, kind) ? kind as FaultKind : undefined,
    version: typeof version === "string" && versions.some((item) => item === version) ? version : undefined,
    process: process === "ui" || process === "vpn" ? process : undefined,
    range: range === 1 || range === 3 ? range : undefined,
    sort: sort === "recent" ? sort : undefined,
    page: typeof page === "number" && Number.isSafeInteger(page) && page > 1 ? Math.min(page, 1000) : undefined,
  }
}

export function issueListQuery(search: IssueSearch) {
  return queryOptions({
    queryKey: ["preview-issues", search],
    queryFn: async ({ signal }) => {
      await previewDelay(signal)
      const query = search.q?.trim().toLowerCase() ?? ""
      const range = search.range ?? dayCount
      const start = firstDay + (dayCount - range) * dayMs
      const shown = new Set(issues.filter((issue) =>
        (!search.kind || issue.kind === search.kind) &&
        (!search.process || issue.process === search.process) &&
        (!query || `${issue.id} ${issue.title} ${issue.module} ${issue.frame}`.toLowerCase().includes(query)),
      ).map((issue) => issue.id))

      const matching = incidents.filter((item) =>
        shown.has(item.issueId) && item.day >= start &&
        (!search.version || item.version === search.version),
      )
      const grouped = issues.flatMap((issue) => issueRows(issue, matching))
      grouped.sort((a, b) => search.sort === "recent"
        ? b.lastSeen - a.lastSeen || b.count - a.count
        : b.count - a.count || b.lastSeen - a.lastSeen)
      const trend = Array.from({ length: range }, (_, index) => {
        const day = start + index * dayMs
        return { day, count: matching.filter((item) => item.day === day).length }
      })
      const maxPage = Math.max(1, Math.ceil(grouped.length / pageSize))
      const page = Math.min(maxPage, search.page ?? 1)

      return {
        total: matching.length,
        groupCount: grouped.length,
        pending: matching.filter((item) => !item.symbolized).length,
        trend,
        rows: grouped.slice((page - 1) * pageSize, page * pageSize),
        page,
        maxPage,
      }
    },
    placeholderData: keepPreviousData,
  })
}

export function issueQuery(id: string) {
  return queryOptions({
    queryKey: ["preview-issue", id],
    queryFn: async ({ signal }) => {
      await previewDelay(signal)
      const issue = issues.find((item) => item.id === id)
      if (!issue) return null
      const timeline = incidents
        .filter((item) => item.issueId === id)
        .sort((a, b) => b.occurredAt - a.occurredAt)
      return { issue: issueRows(issue, timeline)[0], timeline }
    },
  })
}

export function incidentQuery(issueId: string, id: string) {
  return queryOptions({
    queryKey: ["preview-incident", issueId, id],
    queryFn: async ({ signal }) => {
      await previewDelay(signal)
      const issue = issues.find((item) => item.id === issueId)
      const incident = incidents.find((item) => item.id === id && item.issueId === issueId)
      return issue && incident ? { issue, incident, evidence: makeEvidence(issue) } : null
    },
  })
}

function issueRows(issue: Issue, all: Incident[]): IssueRow[] {
  const own = all.filter((item) => item.issueId === issue.id)
  if (!own.length) return []
  return [{
    ...issue,
    count: own.length,
    firstSeen: Math.min(...own.map((item) => item.occurredAt)),
    lastSeen: Math.max(...own.map((item) => item.occurredAt)),
    versions: versions.filter((version) => own.some((item) => item.version === version)),
  }]
}

export type Evidence = {
  source: string
  frame: string[]
  stack: { name: string; location: string }[]
}

function makeEvidence(issue: Issue): Evidence[] {
  const go = issue.kind === "go_panic"
  const native = issue.kind === "native_crash"
  const system = {
    source: "HiAppEvent",
    frame: go || native
      ? [`pc 0x00012f0  ${issue.module}`, "pc 0x00002a8  libuv.so", "pc 0x0000410  libc.so"]
      : [`${issue.module}:118:12`, "entry/src/main/ets/pages/Entry.ets:62:7"],
    stack: [
      { name: go ? "runtime.raise" : issue.frame, location: go ? "runtime/os_linux.go:193" : `${issue.module}:118` },
      { name: go || native ? "ProcessFault" : "dispatchEvent", location: go || native ? "runtime/fault.go:62" : "Entry.ets:62" },
    ],
  }
  if (!go) return [system]

  return [{
    source: "Go runtime",
    frame: [`${issue.frame} + 0x94`, "vpn.(*Service).Reload + 0x38", "runtime.goexit + 0x1"],
    stack: [
      { name: issue.frame, location: "core/tunnel/config.go:118" },
      { name: "vpn.(*Service).Reload", location: "core/vpn/service.go:246" },
      { name: "runtime.goexit", location: "runtime/asm_arm64.s:1260" },
    ],
  }, system]
}

function previewDelay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    }, 145)
    function abort() {
      window.clearTimeout(timer)
      reject(signal.reason)
    }
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
  })
}

const dateTime = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  hour12: false, timeZone: "Asia/Shanghai",
})
const date = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", timeZone: "Asia/Shanghai",
})
export const formatTime = (time: number) => dateTime.format(time)
export const formatDay = (time: number) => date.format(time)
