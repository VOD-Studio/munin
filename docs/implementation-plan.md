# Munin 崩溃诊断实现方案

Munin 接收 ArkClash 用户主动启用的崩溃诊断报告，按故障原因聚合，并把发布包的栈帧还原到源码。首版覆盖 ArkTS 崩溃、Native 崩溃、Go panic 和应用冻屏。ArkClash 继续用 HiAppEvent 与 Go `SetCrashOutput` 采集故障，UI 进程负责整理和发送，Munin 负责校验、持久化、聚合与查询。 [ArkClash ADR-0047](https://github.com/VOD-Studio/ArkClash/blob/8b09fee520a5c785c9629d7095115242af93250a/docs/adr/0047-persistent-run-events-and-log-redaction-switch.md)

## 技术基线

版本以 2026-12-10 为基准。PostgreSQL 官方对每个主版本提供五年维护。Munin 以最新稳定的 **PostgreSQL 19.0** 起步，部署固定在 **19 系列**，日常跟进 `19.x` 安全和缺陷修复。19 系列的官方支持截至 **2031-11-19**，跨主版本升级单独验证。 [PostgreSQL 版本政策](https://www.postgresql.org/support/versioning/) · [PostgreSQL 19 发布公告](https://www.postgresql.org/about/news/postgresql-19-released-3449/)

| 组件 | 首次构建基线 | 用途 |
| --- | --- | --- |
| Axum | **0.8.9** | HTTP 接收、健康检查、内部查询 |
| Tokio | 1.54.1 | 异步运行时、信号与任务退出 |
| tower-http | 0.7.1 | 请求体上限、超时与追踪 |
| SQLx | 0.9.1 | PostgreSQL 连接池、SQL 与迁移 |
| PostgreSQL | **19.0**，开发与 CI 用 `postgres:19.0` | 报告、聚合和符号化任务 |

Rust 使用稳定通道，`Cargo.toml` 声明最低版本 1.100.1，依赖通过 `Cargo.lock` 锁定。SQLx 启用 PostgreSQL、Tokio、Rustls、迁移和 UUID、时间、JSON 类型支持。生产镜像记录具体补丁版本及摘要，开发与 CI 使用同一 PostgreSQL 补丁版本。 [Axum 0.8.9](https://github.com/tokio-rs/axum/releases/tag/axum-v0.8.9) · [Tokio 1.54.1](https://docs.rs/crate/tokio/1.54.1) · [tower-http 0.7.1](https://docs.rs/crate/tower-http/0.7.1) · [SQLx 0.9.1](https://docs.rs/crate/sqlx/0.9.1) · [PostgreSQL 官方容器镜像](https://hub.docker.com/_/postgres)

## 步骤 1 建立服务与开发环境

1. 创建一个 Rust 应用。按 `api`、`db`、`symbolication` 和 `config` 组织代码，把 SQL 迁移放进 `migrations/`。同一二进制提供 `serve`、`migrate`、`symbols register` 和 `prune` 子命令。
2. 提供本地 Compose 配置和环境变量示例。配置包含公网与内部监听地址、`DATABASE_URL`、内部访问令牌、符号目录、连接池与保留期限。生产环境从外部注入凭据，数据库跨主机连接使用 TLS 并校验证书。
3. 配置两个监听入口。反向代理把公网 HTTPS 流量转给接收入口，内部入口承载就绪检查、查询和指标。公网 `GET /livez` 只反映 HTTP 进程存活，内部 `GET /readyz` 用有时限的数据库查询确认服务可用。部署通过独立的 `migrate` 步骤先更新数据库，应用在数据库可用且迁移版本兼容时才就绪。
4. 设置 PostgreSQL 连接池、连接获取超时和查询超时。接收与符号化各有并发预算，收到退出信号时先停止接新请求和认领任务，再等在途事务结束。

**验收**　全新环境能启动 PostgreSQL 19.0、执行迁移并启动 Axum。数据库停止时存活检查仍通过，就绪检查返回 `503`，数据库恢复后就绪检查恢复。

## 步骤 2 定义 ArkClash 上报协议

### 请求和字段

使用 `POST /v1/projects/{project}/reports`，单请求提交一份证据。首个项目为 `arkclash`，每个项目由服务端配置，客户端的构建标识只用于诊断与符号匹配。

```json
{
  "schema_version": 1,
  "event_id": "3024b812-2b84-440b-ad9c-e25fdb45f64a",
  "occurred_at": "2026-12-10T08:04:21Z",
  "kind": "native_crash",
  "source": "hiappevent",
  "process": "vpn",
  "build": {
    "app_version": "0.7.0",
    "release_id": "arkclash-0.7.0-arm64-a1",
    "abi": "arm64-v8a",
    "os_api": 26
  },
  "signal": { "number": 6, "code": -6 },
  "frames": [
    {
      "type": "native",
      "module": "libclash.so",
      "elf_build_id": "02468ace13579bdf02468ace13579bdf02468ace",
      "relative_pc": "0x12f0"
    }
  ]
}
```

| 字段 | 语义 |
| --- | --- |
| `event_id` | 客户端在证据首次入队前生成的 UUID，同一证据重试时保持不变 |
| `incident_id` | 可选的崩溃关联 UUID，仅在确认为同一个 VPN 宿主故障时由多份证据共用。缺省以该证据的 `event_id` 建立故障实例 |
| `kind` 与 `source` | `arkts_crash`、`native_crash`、`app_freeze` 来自 `hiappevent`，`go_panic` 来自 `go_runtime` |
| `process` | 进程角色 `ui`、`vpn` 或 `other` |
| `occurred_at` | 故障发生时刻，使用 UTC。服务端另记 `received_at` |
| `build` | 故障时的版本和 ABI，`release_id` 用于定位相应发版产物。历史构建无法确认时允许缺少 `release_id`，保留已知版本或帧内 ELF Build ID |
| `frames` | 从故障线程或协程栈顶开始。Native 帧包含模块名、ELF Build ID 与模块相对 PC。ArkTS 帧包含合法模块键和生成代码行列。Go 帧包含去掉实参的函数名与可选源码位置 |

使用 Rust 的强类型对象反序列化，逐层拒绝未知字段、非法枚举组合和越界值。按帧类型校验模块、标识符和相对路径，处理栈帧里的 URL、IP、绝对路径及用户输入。首版载荷限定为结构化故障字段，异常正文、panic 实参、完整日志、订阅与节点信息、连接和 DNS 数据、持久设备标识都在允许范围之外。服务端在验证后入库，错误响应只返回字段错误码和随机请求 ID。

### 请求限制与客户端行为

初始限制为 `application/json`、未压缩请求、每份最多 64 KiB 和 64 帧。反向代理和 Axum 均执行大小限制，测试覆盖有、无 `Content-Length` 的请求。新事件的 `occurred_at` 接受过去 7 天加 15 分钟时钟容差，未来接受 15 分钟容差。永久拒绝和可重试故障使用客户端可区分的响应。 [tower-http 请求体限制](https://docs.rs/tower-http/0.7.1/tower_http/limit/struct.RequestBodyLimitLayer.html)

| HTTP | 服务端语义 | 客户端动作 |
| --- | --- | --- |
| `201` | 新证据已提交 | 校验响应中的 `event_id`，标记已送达 |
| `200` | 此 ID 的同一载荷已提交 | 同样标记已送达 |
| `409` | 同一 ID 对应不同载荷 | 停止重试该条，记录本地错误码 |
| `400`、`413`、`415`、`422` | 无效 JSON、超限、不支持的格式或字段校验失败 | 停止重试该条 |
| `404` | 项目或协议路由不可用 | 暂停向该目标上传，保留队列至配置恢复或过期 |
| `408`、`429`、`5xx`、超时或断网 | 暂时无法确认 | 用原 ID 和原载荷重试，遵循 `Retry-After` |

成功体固定为 `schema_version`、`event_id` 和 `status`，其中 `201` 对应 `accepted`，`200` 对应 `duplicate`。响应无法解析或 ID 不一致时，客户端保留该条，并按状态码处理可识别的拒绝。开源安装包使用公开项目标识，反向代理做面向来源地址的短期内存限流和全局配额，应用限制并发入库，生产和测试项目各有配额。限流地址与请求体均排除在持久访问日志、追踪和指标标签之外。内部查询和符号登记使用独立凭据。

**验收**　用固定时钟验证样例、重复 ID、未知字段、单条超限、敏感数据以及有效与无效的帧格式。客户端和服务端共享同一组净化后的协议样例。

## 步骤 3 建立 PostgreSQL 表与接收事务

| 表 | 主要字段和约束 |
| --- | --- |
| `projects` | 内部 ID、唯一项目标识、是否接收上报 |
| `reports` | 复合主键 `(project_id, event_id)`，关联故障实例、来源、接收与发生时间、构建元数据、允许字段构成的帧数组、规范化载荷摘要、符号化状态与租约 |
| `incidents` | 复合主键 `(project_id, incident_id)`，关联问题、代表证据、首次接收时刻、发生时刻、到期时间 |
| `issues` | 问题 ID、指纹版本、故障类型和规范化指纹，`(project_id, fingerprint_version, fingerprint)` 唯一 |
| `symbol_artifacts` | 项目、符号类型、构建键、ABI、受控存储路径与 SHA-256，同一构建键的内容固定 |

常用过滤字段使用普通列，栈帧和结构化构建元数据使用 `jsonb`。跨表外键带 `project_id`。查询索引覆盖 `(project_id, issue_id, occurred_at, incident_id)`、项目接收时间和实际需要的构建过滤项，清理索引 `expires_at`，符号化分别索引待办时间和处理中的租约截止时间。证书和数据库凭据留在部署配置中。

1. 在事务外完成大小检查、结构校验和规范化。用固定顺序序列化规范化后的 v1 载荷，再计算 SHA-256。同一数据的 JSON 键顺序与空白差异产生相同摘要。
2. 在 PostgreSQL 默认的 `READ COMMITTED` 下创建或锁定对应的 `incidents` 行，再写 `reports`。用 `INSERT … ON CONFLICT DO NOTHING RETURNING …` 识别并发重复。命中已提交条目时，比对摘要并回滚本次事务中产生的临时写入，分别返回 `200` 或 `409`。
3. 新报告在同一事务内更新代表证据，写入初始问题归属，并记录待符号化状态。只接受 VPN 的 Go panic 和终止型 Native `SIGABRT` 使用共享关联 ID。已存在关联 ID 时，校验进程角色、已知构建信息和发生时刻是否相容，失配按独立故障入库。先提交事务，再返回 `201`。数据库不可用、连接池耗尽或提交结果未知时返回可重试响应。
4. 一个问题可以包含多次故障，一个故障可以有多份证据。报告查询按证据展示，问题数量按 `incidents` 统计。收到补充证据或符号化后，在同一事务内更新该故障的代表证据和归属，聚合查询直接读取当前归属。 [PostgreSQL INSERT 与 ON CONFLICT](https://www.postgresql.org/docs/19/sql-insert.html)

**验收**　用真实 PostgreSQL 19 并发提交同一 ID，数据库只保留一份证据。同 ID 异内容返回 `409` 且原记录完整。模拟数据库已提交但客户端没收到响应，重试返回 `200`。注入事务失败后，查询找不到孤立的故障或问题行。

## 步骤 4 接入 ArkClash 的采集、队列与上传

1. 在 `AppEventLog` 的 HiAppEvent 回调接入报告构建。先从 `exception.frames` 或 `exception.stack` 取结构化帧，信息不足时按需解析有限大小的 `external_log`，队列成功接管后释放系统日志副本。只有摘要也能形成报告。本地写盘失败时短暂重试，按有界维护策略清理系统副本，避免耗尽系统故障日志额度。观察者在进程入口注册，栈解析和磁盘处理在首帧后异步执行。 [ArkClash AppEventLog](https://github.com/VOD-Studio/ArkClash/blob/8b09fee520a5c785c9629d7095115242af93250a/entry/src/main/ets/pages/AppEventLog.ets#L121-L214) · [HiAppEvent 常见问题](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/hiappevent-faq/)
2. 在 Go 设置崩溃输出时，为本次 VPN 宿主生成随机关联 UUID，并随崩溃文件保留小型本地元数据。元数据记录宿主 PID、启动时间或代次、构建身份，并随崩溃原文一起轮转。UI 同时扫描当前及归档文件，解析出错协程的函数帧。终止型 Native `SIGABRT` 只有在进程和时间证据都能唯一定位到同一宿主代次时，才沿用该 UUID。Go 与系统证据可先后送达，Munin 对已关联的证据计为一个故障。无法确认关联的证据各自展示。 [ArkClash Go 崩溃输出](https://github.com/VOD-Studio/ArkClash/blob/8b09fee520a5c785c9629d7095115242af93250a/core/internal/diagnostics/events.go#L92-L130) · [华为崩溃事件字段](https://developer.huawei.com/consumer/en/doc/HarmonyOS-Guides/hiappevent-watcher-crash-events/)
3. UI 作为队列唯一写入方。用同目录临时文件加原子改名提交已净化的报告，恢复时跳过未完成写入。用本地来源键记录已入队或已处理的证据，队列记录与处理状态采用同一个原子持久化单元。HiAppEvent 的系统 `uuid` 标识同类故障，本地来源键还需要事件时间、进程运行标识或 PID。Go 使用宿主代次识别当前文件和归档副本。
4. 队列以 2 MiB 和 7 天为初始上限，超限优先淘汰过期和最旧未发送条目，已确认的本地记录随同一时间窗口清理。默认关闭自动上报，开启时从授权时刻开始收集。关闭时先更新授权状态，撤销在途请求、停止重试并清理未发送条目，已经到达服务端的报告按保留政策到期。授权与队列均排除在备份同步之外。
5. 首帧之后、应用回到前台或网络变化时尝试上传，单次请求初始超时 5 秒，同一时间只发送一条。失败采用带随机抖动的指数退避，持久化下一次尝试时间，退出应用后由下一次启动恢复。没有待发报告时保持空闲。
6. ArkClash 的 TUN 配置排除本应用。首版把自动上传接到已就绪的 mihomo 出站，按用户当前规则发送。若现有受控网络入口无法发送 POST，则新增经过 controller 认证、目标固定为已部署 Munin HTTPS 地址的窄入口，关闭跨域重定向并限制报文大小。VPN 内核只处理这笔显式的出站请求，授权、队列和重试均由 UI 管理。内核未就绪时保留队列，直传由用户在界面单独选择。 [ArkClash VPN 路由](https://github.com/VOD-Studio/ArkClash/blob/8b09fee520a5c785c9629d7095115242af93250a/entry/src/main/ets/vpn/ClashVpnAbility.ets#L590-L606)

**验收**　默认关闭时抓包观察到零上报请求。断网、重启和 VPN 崩溃后队列可恢复。代理不可用时报告留队，恢复后只入库一次。分别验证代理规则命中、真实出口和显式直传，覆盖队列满、关闭授权和上传响应丢失。

## 步骤 5 归档符号并实现故障聚合

### ArkClash 发版产物

1. 每次 HAP 构建生成可写入包内的 `release_id`，以提交、构建产物变体、ABI 和构建标识建立可查的发布清单。通过故障时的构建信息、映射清单或实际 ELF Build ID 回查符号。升级前发生的故障沿用当时能确认的构建身份。
2. 从每个发版 ELF 的同一次链接中保留独立调试符号，再裁剪分发产物。覆盖 `libclash.so` 与对应 NAPI 桥接库。CI 从最终 HAP 抽取分发库，校验 ELF Build ID 与符号档匹配，并用已知相对 PC 做一次还原。当前 `libclash.so` 通过 `-s -w` 构建，实施时将符号拆分放在裁剪之前。 [ArkClash 内核构建脚本](https://github.com/VOD-Studio/ArkClash/blob/8b09fee520a5c785c9629d7095115242af93250a/scripts/core/build.sh#L52-L74)
3. 为每种 HAP 变体保存对应的 ArkTS `sourceMaps.map`，启用混淆时同时保存 `nameCache.json`。将符号和 SHA-256 清单上传到受控产物库，用内部命令登记。发布门禁校验清单完整、构建可匹配，并执行 Native 与 ArkTS 各一份已知栈还原。 [华为 hstack](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-command-line-hstack/)

### Munin 符号化任务

1. 报告入库后，后台任务使用 PostgreSQL `FOR UPDATE SKIP LOCKED` 认领一批可处理的报告，写入租约令牌与截止时间后立即提交。工具在事务外运行，分别使用匹配的 ELF 调试文件与 ArkTS 映射。Go 已经提供的函数和行号可直接规范化。 [PostgreSQL SELECT 与 SKIP LOCKED](https://www.postgresql.org/docs/19/sql-select.html)
2. 只从已登记的只读符号目录加载可信产物。子进程有输入和输出上限、超时及并发上限。工具结果作为独立的还原帧写回。写回事务沿用接收事务的锁顺序，先锁故障实例，再比对证据的租约令牌，更新结果与问题归属。租约超时可重新认领，缺符号的报告保留待匹配状态，登记产物时唤醒对应任务。
3. 同一故障的代表证据按可定位程度选择。已解析的 Go panic 应优先于同次故障的通用 `SIGABRT`，同等质量用稳定规则决定。原始结构化证据仍可在详情页查询。
4. 指纹 v1 使用进程角色、故障类别和前 3 个有意义的归一化业务栈帧，排除可变文本、绝对地址与源码行号。未符号化时使用构建身份、模块和相对位置形成构建内指纹。缺少可用帧时按构建和诊断类型形成低置信度组，并在查询中显示该状态。符号化完成后重新计算指纹，移动故障归属，故障实例 ID 保持稳定。

**验收**　用与正式发布同流程构建并安装的 HAP 在真机产生 ArkTS、Native、Go 与冻屏样本。Native 和 ArkTS 能还原到对应源码位置，同一 Go 崩溃先后收到两份证据时只算一次。把符号晚于报告登记，验证任务补跑和临时分组归并。用错误构建的符号验证系统保留原始报告并显示缺符号状态。

## 步骤 6 提供查询、保留策略与运维指标

1. 在内部入口实现三个只读查询。问题列表按时间窗、应用版本、故障类别与进程角色过滤并显示次数、首见、末见。问题详情按 `occurred_at` 和稳定 ID 游标分页。故障详情展示结构化原帧、还原帧、构建、证据来源与符号状态。为查询设定最大页长及时间窗。
2. 以 `first_received_at + 30 天` 计算每个故障实例的到期时间，`prune` 定时按有索引的小批次清理到期故障及其报告，再清理空问题。符号保留覆盖对应版本的支持期，再加报告保留期。生产备份建议滚动保留 7 天，恢复后先执行到期清理再接流量，备份过期规则同样纳入检查。
3. 指标包括各状态接收次数、入库延迟、限流、数据库池等待、符号化待办的数量与最老等待时间、清理时间和失败次数。服务日志记录路由模板、状态及耗时，反向代理入口、Axum、数据库错误处理和符号工具统一核对敏感数据不会进入持久日志。
4. 内部 JSON 查询通过版本化管理 API 提供给独立构建的 React SPA。问题列表、单次故障和组件规则见 [后台界面与组件规范](admin-ui-design.md)。需要团队告警时，Munin 可把已净化的报告映射为 Sentry 兼容事件交给 GlitchTip，ArkClash 继续使用 v1 协议。 [GlitchTip 错误追踪与告警](https://glitchtip.com/documentation/error-tracking/)

**验收**　同一次故障补充证据后，问题列表和详情计数一致。构造过期和未过期数据验证批量清理边界，并从实际备份恢复一遍。监控能区分入库故障、符号待办积压和匿名入口限流。报表指标称为「收到的故障数」，它对应授权且能送达的样本。

## 步骤 7 分阶段上线

| 阶段 | 操作 | 进入下一阶段的条件 |
| --- | --- | --- |
| 开发与 CI | 在 PostgreSQL 19.0 容器跑空库迁移、升级迁移、并发接收、崩溃重试、租约回收和过期清理 | 固定样本可复现，迁移与事务测试通过 |
| 测试部署 | 部署到独立的测试项目，限制数据入口，用真机与发版流程验证上报和符号化 | 抓包确认实际出口，正式构建同源符号可以还原栈，敏感样本只出现在本地测试夹具 |
| 小范围试用 | 开放主动授权，记录实际事件量、错误率、符号命中率、待办积压和存储增长 | 已核对真实数据量下的限流和容量，并完成一次备份恢复演练 |
| 正式发布 | 固定应用镜像摘要，先跑迁移，再切换流量，最后检查接收、查询和保留计划 | 可通过限流或暂停接收回退，兼容的上一版服务可读取迁移后的表，客户端可按原 ID 恢复重传 |

跨版本按先扩展数据库、再上线新应用、最后收紧列约束的顺序迁移。暂停接收时返回带 `Retry-After` 的 `503`。ArkClash 发布前在同一真机对照冷启动到可操作时间、代理待机及新连接建立延迟，观察上传故障和大量待发事件时的表现。上线容量目标依据测试部署的测量结果确定。 [ArkClash 性能目标](https://github.com/VOD-Studio/ArkClash/blob/8b09fee520a5c785c9629d7095115242af93250a/AGENTS.md#L10-L16)
