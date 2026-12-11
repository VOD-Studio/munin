import { Link } from "@tanstack/react-router"
import { Activity, ArrowLeft, Check, Clock3, SearchX } from "lucide-react"
import type { ReactNode } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { kindLabels, type Evidence, type FaultKind, type IssueSearch, type SymbolState } from "./admin-data"

export function FaultBadge({ kind }: { kind: FaultKind }) {
  return <Badge variant="outline" className="fault-badge" data-kind={kind}>
    <span aria-hidden="true" />{kindLabels[kind]}
  </Badge>
}

const symbolLabels = {
  pending: "待符号化",
  missing: "缺少匹配符号",
  partial: "部分符号化",
  resolved: "已符号化",
  unavailable: "无可匹配的构建信息",
}

export function SymbolStatus({ status }: { status?: SymbolState }) {
  const ready = status === "resolved"
  return <span className="symbol-status" data-ready={ready}>
    {ready ? <Check size={14} aria-hidden="true" /> : <Clock3 size={14} aria-hidden="true" />}
    {status === undefined ? "未符号化" : symbolLabels[status]}
  </span>
}

export function PageHeader({ title, description, meta, actions }: {
  title: string
  description: string
  meta?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="page-heading">
      <div>
        {meta && <div className="heading-meta">{meta}</div>}
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions && <div className="heading-actions">{actions}</div>}
    </div>
  )
}

export function EmptyState({ title, description, action }: {
  title: string
  description: string
  action?: ReactNode
}) {
  return <div className="empty-state">
    <span className="empty-icon"><SearchX size={22} aria-hidden="true" /></span>
    <h2>{title}</h2>
    <p>{description}</p>
    {action}
  </div>
}

export function PendingPage() {
  return <div className="page pending-page" aria-label="加载中" aria-busy="true">
    <Skeleton className="pending-title" />
    <Skeleton className="pending-detail" />
    <Skeleton className="pending-panel" />
  </div>
}

export function MissingPage({ search }: { search?: IssueSearch }) {
  return <div className="page panel">
    <EmptyState title="找不到这条记录" description="返回问题列表，查看可用的故障记录。"
      action={<Button asChild variant="outline"><Link to="/issues" search={search}><ArrowLeft aria-hidden="true" />返回列表</Link></Button>}
    />
  </div>
}

export function StackViewer({ evidence, ready }: { evidence: Evidence; ready: boolean }) {
  return (
    <Tabs defaultValue={ready ? "symbolized" : "collected"} className="stack-viewer">
      <TabsList variant="line" className="view-tabs" aria-label="堆栈格式">
        <TabsTrigger value="symbolized" disabled={!ready}>符号化堆栈</TabsTrigger>
        <TabsTrigger value="collected">采集堆栈</TabsTrigger>
      </TabsList>
      <TabsContent value="symbolized">
        <ol className="stack-frames">
          {evidence.stack.map(({ name, location, index }, position) => (
            <li key={index ?? position}>
              <span className="frame-index">{String(index ?? position).padStart(2, "0")}</span>
              <code>{name}</code>
              <code className="frame-location">{location}</code>
            </li>
          ))}
        </ol>
      </TabsContent>
      <TabsContent value="collected">
        <pre className="collected-stack">{evidence.frame.length ? evidence.frame.join("\n") : "未采集到堆栈帧。"}</pre>
      </TabsContent>
    </Tabs>
  )
}

export function LoadError({ retry }: { retry: () => void }) {
  return <div className="panel">
    <EmptyState title="故障数据加载失败" description="请再试一次。"
      action={<Button variant="outline" onClick={retry}><Activity aria-hidden="true" />重新加载</Button>}
    />
  </div>
}
