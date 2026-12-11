# Munin

ArkClash 崩溃诊断服务。开发环境使用 Rust 和 PostgreSQL 19，实施计划见 [docs/implementation-plan.md](docs/implementation-plan.md)。

后台 SPA 的本地联调和组件规范见 [后台界面与组件规范](docs/admin-ui-design.md)。

## 本地运行

依次启动数据库、运行迁移和启动 Munin。示例数据库凭据用于本机开发。

```sh
cp .env.example .env
set -a
. ./.env
set +a
docker compose up -d --wait
cargo run --locked -- migrate
cargo run --locked -- serve
```

打开另一个终端检查服务。

```sh
curl -f http://127.0.0.1:8080/livez
curl -f -i http://127.0.0.1:8081/readyz
```

`/livez` 返回 `200` 时 HTTP 进程可用。`/readyz` 返回 `204` 时 PostgreSQL 可用且已应用匹配的迁移。修改本地数据库端口时，同步调整 `MUNIN_DB_PORT` 和 `DATABASE_URL`。

## 生产镜像

部署环境提供 `DATABASE_URL`，地址须能从容器访问。数据库使用 PostgreSQL 19.0，跨主机连接使用 `sslmode=verify-full` 校验证书。以下示例将端口发布到宿主机回环地址，供同机的反向代理和探针使用。

```sh
docker build -t munin:local . &&
docker run --rm --read-only --env DATABASE_URL munin:local migrate &&
docker run -d --name munin --restart unless-stopped --stop-timeout 15 --read-only \
  --env DATABASE_URL --env MUNIN_INTERNAL_BIND=0.0.0.0:8081 \
  -p 127.0.0.1:8080:8080 -p 127.0.0.1:8081:8081 munin:local
```

正式部署按摘要固定应用和数据库镜像。迁移成功后启动服务并验证 `/livez` 和 `/readyz`，公网 HTTPS 代理只转发 `8080`。镜像默认将 `8081` 绑定在容器回环地址，容器外的探针可按示例覆盖监听地址，通过受控网络访问。

发布时将 `Cargo.toml` 中的版本号与 Git 标签对齐。推送 `v<版本>` 后，CI 验证并发布同一个生产镜像，自动生成 GitHub Release。从本机构建并部署到 xun 使用 `fish scripts/deploy-xun.fish`。详见 [xun Podman 部署](deploy/xun/README.md)。

## 试发一份崩溃报告

以下命令会生成一条模拟报告，再用相同 ID 和内容发送第二次。两次分别返回 `201 accepted` 和 `200 duplicate`。

```sh
event_id=$(cat /proc/sys/kernel/random/uuid)
occurred_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
report=$(cat <<EOF
{
  "schema_version": 1,
  "event_id": "$event_id",
  "occurred_at": "$occurred_at",
  "kind": "native_crash",
  "source": "hiappevent",
  "process": "vpn",
  "build": {"app_version": "0.7.0", "abi": "arm64-v8a", "os_api": 26},
  "signal": {"number": 6, "code": -6},
  "frames": [{"type": "native", "module": "libclash.so", "relative_pc": "0x12f0"}]
}
EOF
)
for attempt in 1 2; do
  curl -i http://127.0.0.1:8080/v1/projects/arkclash/reports \
    -H 'Content-Type: application/json' --data "$report"
done
```

## 登记调试符号

由发版流程或管理员把符号文件放入 `MUNIN_SYMBOL_DIR`，文件名使用其小写 SHA-256 摘要。登记命令与服务使用同一数据库。Native 调试文件使用 GNU ELF Build ID 作为构建键，ArkTS 使用构建时分配的 `release_id`。同一个项目、符号类型、ABI 和构建键只能登记同一份文件。

```sh
munin symbols register arkclash native arm64-v8a "$elf_build_id" "$debug_sha256"
munin symbols register arkclash arkts arm64-v8a "$release_id" "$source_maps_sha256"
```

Native 调试文件必须包含对应分发库的 DWARF 行号信息。ArkTS 使用该次 HAP 构建输出的 [DevEco sourceMaps.map](https://developer.huawei.com/consumer/en/doc/harmonyos-guides/ide-exception-stack-parsing-principle/)。

为 `munin serve` 设置 `MUNIN_SYMBOL_DIR` 可开启后台符号化。容器部署时把该目录只读挂载，并让服务用户能读取文件。Native 按项目、ABI 和帧内 Build ID 匹配，ArkTS 按项目、ABI 和报告的 `release_id` 匹配。新符号登记后会补跑等待匹配的报告，后台详情保留采集堆栈并展示已还原的位置。

归组最多使用代表证据的前 3 帧。参与归组的帧都有符号名称时，可将不同构建中的同一故障归在一起，单次故障编号及详情链接保持有效。只有源码位置时沿用构建内分组。
