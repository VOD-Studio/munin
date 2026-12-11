import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query"

export const kindLabels = {
  go_panic: "Go panic",
  native_crash: "Native 崩溃",
  arkts_crash: "ArkTS 崩溃",
  app_freeze: "应用冻屏",
} as const

export const processLabels = { vpn: "VPN 进程", ui: "UI 进程", other: "其他进程" } as const
export const projectLabels = { arkclash: "正式项目", "arkclash-test": "测试项目" } as const
export const sourceLabels = { hiappevent: "HiAppEvent", go_runtime: "Go runtime" } as const

export type FaultKind = keyof typeof kindLabels
export type Process = keyof typeof processLabels
export type Project = keyof typeof projectLabels
type Range = 1 | 3 | 7
type Sort = "count" | "recent"

export type IssueSearch = {
  project?: Project
  q?: string
  kind?: FaultKind
  version?: string
  process?: Process
  range?: Range
  sort?: Sort
  after?: string
  before?: string
}

type Frame =
  | { type: "native"; module: string; relative_pc: string; elf_build_id: string | null }
  | { type: "arkts"; module: string; line: number; column: number }
  | { type: "go"; function: string; file: string | null; line: number | null }

export type SymbolState = "pending" | "missing" | "partial" | "resolved" | "unavailable"

type ResolvedFrame = {
  index: number
  name: string | null
  file: string
  line: number
  column: number | null
}

type Issue = {
  id: string
  kind: FaultKind
  process: Process
  frame: Frame | null
  resolvedFrame?: ResolvedFrame | null
}

type IssueSummary = Issue & {
  count: number
  firstSeen: number
  lastSeen: number
  versions: string[]
}

type IssueList = {
  total: number
  groupCount: number
  versions: string[]
  trend: { day: number; count: number }[]
  rows: IssueSummary[]
  previousCursor: string | null
  nextCursor: string | null
}

type IssueDetail = {
  issue: IssueSummary
  representativeId: string
  symbolStatus?: SymbolState
  timeline: { id: string; version: string; occurredAt: number; symbolStatus?: SymbolState }[]
  nextCursor: string | null
}

type ReportEvidence = {
  id: string
  kind: FaultKind
  source: keyof typeof sourceLabels
  process: Process
  occurredAt: number
  build: { app_version: string; abi: string; release_id: string | null; os_api: number }
  signal: { number: number; code: number } | null
  frames: Frame[]
  symbolStatus?: SymbolState
  symbolizedFrames?: ResolvedFrame[]
}

type IncidentDetail = {
  incident: { id: string; occurredAt: number; version: string; releaseId: string | null; abi: string }
  issue: Issue
  reportCount: number
  evidence: ReportEvidence[]
}

export type Evidence = {
  frame: string[]
  stack: { name: string; location: string; index?: number }[]
}

export function parseIssueSearch(input: Record<string, unknown>): IssueSearch {
  const { project, q, kind, version, process, range, sort, after, before } = input
  return {
    project: project === "arkclash-test" ? project : undefined,
    q: typeof q === "string" && q !== "" ? Array.from(q).slice(0, 120).join("") : undefined,
    kind: typeof kind === "string" && Object.hasOwn(kindLabels, kind) ? kind as FaultKind : undefined,
    version: typeof version === "string" && /^[0-9A-Za-z.+-]{1,48}$/.test(version) ? version : undefined,
    process: typeof process === "string" && Object.hasOwn(processLabels, process) ? process as Process : undefined,
    range: range === 1 || range === 3 || range === 7 ? range : undefined,
    sort: sort === "recent" ? sort : undefined,
    after: typeof after === "string" && /^\d{1,19}\.\d{1,19}\.\d{1,19}$/.test(after) ? after : undefined,
    before: after === undefined && typeof before === "string" && /^\d{1,19}\.\d{1,19}\.\d{1,19}$/.test(before) ? before : undefined,
  }
}

export function issueListQuery(search: IssueSearch) {
  const { project = "arkclash", ...filters } = search
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) params.set(key, String(value))
  }
  return queryOptions({
    queryKey: ["admin-issues", project, filters],
    queryFn: async ({ signal }) => {
      const data = await request<IssueList>(project, "", params, signal)
      if (data === null) throw new Error("Unknown project")
      return data
    },
    placeholderData: (previous, query) => query?.queryKey[1] === project ? previous : undefined,
  })
}

export function issueQuery(project: Project, id: string) {
  return infiniteQueryOptions({
    queryKey: ["admin-issue", project, id],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => request<IssueDetail>(
      project, `/${encodeURIComponent(id)}`,
      new URLSearchParams(pageParam === null ? undefined : { after: pageParam }), signal,
    ),
    getNextPageParam: (page) => page?.nextCursor ?? undefined,
  })
}

export function incidentQuery(project: Project, issueId: string, id: string) {
  return queryOptions({
    queryKey: ["admin-incident", project, issueId, id],
    queryFn: ({ signal }) => request<IncidentDetail>(
      project, `/${encodeURIComponent(issueId)}/incidents/${encodeURIComponent(id)}`,
      new URLSearchParams(), signal,
    ),
  })
}

async function request<T>(project: Project, path: string, params: URLSearchParams, signal: AbortSignal): Promise<T | null> {
  const query = params.size ? `?${params}` : ""
  const response = await fetch(`/api/admin/v1/projects/${project}/issues${path}${query}`, {
    headers: { Accept: "application/json" }, cache: "no-store", signal,
  })
  if (response.status === 404) return null
  if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
    throw new Error(`Admin request failed (${response.status})`)
  }
  return response.json() as Promise<T>
}

export function issueTitle(issue: Issue) {
  if (issue.resolvedFrame) return issue.resolvedFrame.name ?? formatResolvedFrame(issue.resolvedFrame)
  if (issue.frame === null) return kindLabels[issue.kind]
  return issue.frame.type === "go" ? issue.frame.function : formatFrame(issue.frame)
}

export function issueModule(issue: Issue) {
  if (issue.resolvedFrame) return issue.resolvedFrame.file
  if (issue.frame === null) return null
  return issue.frame.type === "go" ? issue.frame.file : issue.frame.module
}

export function formatFrame(frame: Frame) {
  switch (frame.type) {
    case "native":
      return `${frame.module} + ${frame.relative_pc}`
    case "arkts":
      return `${frame.module}:${frame.line}:${frame.column}`
    case "go":
      if (frame.file === null) return frame.function
      return `${frame.function}  ${frame.file}${frame.line === null ? "" : `:${frame.line}`}`
  }
}

export function formatResolvedFrame({ file, line, column }: ResolvedFrame) {
  return `${file}:${line}${column === null ? "" : `:${column}`}`
}

export function collectedEvidence(report: ReportEvidence): Evidence {
  return {
    frame: report.frames.map((frame) =>
      frame.type === "native" && frame.elf_build_id
        ? `${formatFrame(frame)}  [Build ID ${frame.elf_build_id}]`
        : formatFrame(frame)),
    stack: (report.symbolizedFrames ?? []).map((frame) => ({
      index: frame.index,
      name: frame.name ?? frame.file.split("/").at(-1) ?? frame.file,
      location: formatResolvedFrame(frame),
    })),
  }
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
