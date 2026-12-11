import { Link } from "@tanstack/react-router"
import { ArrowUpRight, Play, RotateCcw } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { FaultBadge, PageHeader, StackViewer, SymbolStatus } from "./diagnostic-components"
import { kindLabels, type Evidence, type FaultKind } from "./demo-data"

const palette = [
  ["页面", "--background"],
  ["面板", "--card"],
  ["正文", "--foreground"],
  ["辅助文字", "--muted-foreground"],
  ["交互强调", "--primary"],
  ["边框", "--border"],
]

const stack: Evidence = {
  source: "Go runtime",
  frame: ["runtime.goexit + 0x1", "main.run + 0x31"],
  stack: [
    { name: "main.run", location: "core/main.go:48" },
    { name: "runtime.goexit", location: "runtime/asm_arm64.s:1260" },
  ],
}

export function ComponentGuide() {
  const [motion, setMotion] = useState(0)
  return (
    <div className="page guide-page">
      <PageHeader title="组件规范" description="查看后台的主题、故障标签、堆栈和动效。" actions={
        <Button asChild variant="outline"><Link to="/login">登录页预览<ArrowUpRight aria-hidden="true" /></Link></Button>
      } />
      <section className="panel detail-panel">
        <div className="detail-panel-heading"><h2>主题与排版</h2><p>Geist · Noto Sans CJK SC · 等宽数字</p></div>
        <div className="swatches">
          {palette.map(([label, property]) => <div key={property} className="swatch">
            <span aria-hidden="true" style={{ backgroundColor: `var(${property})` }} />
            <strong>{label}</strong><code>{property}</code>
          </div>)}
        </div>
      </section>
      <div className="guide-grid">
        <section className="panel detail-panel">
          <div className="detail-panel-heading"><h2>状态标签</h2><p>故障类型与符号状态使用文字和图标。</p></div>
          <div className="guide-samples">
            <div className="badge-samples">
              {(Object.keys(kindLabels) as FaultKind[]).map((kind) => <FaultBadge key={kind} kind={kind} />)}
            </div>
            <div className="badge-samples"><SymbolStatus ready /><SymbolStatus ready={false} /></div>
          </div>
        </section>
        <section className="panel detail-panel">
          <div className="detail-panel-heading"><h2>动效</h2><p>页面切换 220 ms · 控件反馈 140 ms</p></div>
          <div className="guide-samples motion-sample">
            <Button variant="outline" size="sm" onClick={() => setMotion(motion + 1)}><Play aria-hidden="true" />播放</Button>
            <div className="motion-demo" key={motion} data-play={motion > 0}>
              <RotateCcw size={15} aria-hidden="true" />进入状态
            </div>
          </div>
        </section>
      </div>
      <section className="panel detail-panel evidence-panel">
        <div className="detail-panel-heading"><h2>堆栈查看器</h2><p>切换标签可比较源码位置与采集帧。</p></div>
        <StackViewer evidence={stack} ready />
      </section>
    </div>
  )
}
