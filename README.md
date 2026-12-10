# Munin

ArkClash 崩溃诊断服务。开发环境使用 Rust 和 PostgreSQL 19，实施计划见 [docs/implementation-plan.md](docs/implementation-plan.md)。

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
