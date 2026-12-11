# Munin 在 xun 上的部署

在 xun 上以 root 运行 Podman Quadlet，接入现有的 `nginx-proxy` 和 ACME。`munin.rua.plus` 接收报告，`/admin/` 通过 HTTP Basic 认证提供崩溃诊断后台。管理查询路径 `/api/admin/v1/` 使用同一套 HTTP Basic 认证，经 Unix 套接字交给 Munin。PostgreSQL 19.0 运行在独立的内部网络和命名卷上。

## 从本机构建并部署

在干净的 Git 工作区运行 Fish 脚本。脚本使用本机 Docker 构建 Linux amd64 镜像和后台，执行 PostgreSQL 19.0 验收，然后将归档传到 xun。xun 校验归档、用 Podman 加载镜像、执行迁移并检查 HTTPS。镜像按本地镜像 ID 固定，更新前在 xun 保留数据库备份。

```fish
fish scripts/deploy-xun.fish
```

默认使用 RsProxy 和 npmmirror。`CN_MIRROR=false fish scripts/deploy-xun.fish` 切换到上游依赖源，`--build-only` 在本机完成构建和验收。基础镜像仍按 Dockerfile 中的摘要获取。

首次自动部署生成后台用户 `munin` 的密码，保存在 xun 的 `/etc/munin/admin-password`，文件权限为 `0600`。

## 手动使用 GitHub Release 部署

在本地从对应的 GitHub Release 下载 `image.txt`、`SHA256SUMS` 和两份 `.tar.gz` 文件，运行 `sha256sum -c SHA256SUMS`。将发布文件与本目录的部署模板传到 xun，从该目录执行以下命令。发布镜像优先按 `image.txt` 中的摘要从 GHCR 拉取。私有 GHCR 包需要具备读取权限的登录凭据。

```sh
image=$(cat image.txt)
podman pull "$image"
```

## 首次安装

创建 PostgreSQL 管理密码、应用密码和连接 URL。`munin` 数据库角色拥有本应用的数据库，并用于执行迁移。

```sh
set -e
umask 077
openssl rand -hex 32 | tr -d '\n' | podman secret create munin-db-super-password -
password=$(openssl rand -hex 32)
printf '%s' "$password" | podman secret create munin-db-app-password -
printf 'postgres://munin:%s@postgres:5432/munin' "$password" | podman secret create munin-database-url -
unset password

install -d -m 0755 /etc/munin /etc/containers/systemd
install -m 0755 init-db.sh /etc/munin/init-db.sh
install -m 0644 munin.network munin-db.volume munin-db.container munin.container /etc/containers/systemd/
printf '[Image]\nImage=%s\n' "$image" > /etc/containers/systemd/munin.image
systemctl daemon-reload
systemctl start munin-db.service
```

## 准备后台与启动服务

在交互提示里输入后台登录密码。将发行包解压到现有 nginx 静态资源目录，再安装两个对应当前域名的配置文件。

```sh
proxy=/root/docker/nginx-proxy
admin_hash=$(openssl passwd -6)
printf 'munin:%s\n' "$admin_hash" > "$proxy/vhost.d/.munin.htpasswd"
unset admin_hash
chown "0:$(podman exec nginx-proxy id -g nginx)" "$proxy/vhost.d/.munin.htpasswd"
chmod 0640 "$proxy/vhost.d/.munin.htpasswd"

nginx_gid=$(podman exec nginx-proxy id -g nginx)
install -d -m 0755 "$proxy/html/munin"
install -d -m 2750 -o 65532 -g "$nginx_gid" "$proxy/html/munin/.admin-api"
install -d -m 0755 "$proxy/html/munin/admin"
tar --no-same-owner -xzf munin-admin-v*.tar.gz -C "$proxy/html/munin/admin"
install -m 0644 munin.rua.plus.conf "$proxy/vhost.d/munin.rua.plus"
install -m 0644 munin.rua.plus_location.conf "$proxy/vhost.d/munin.rua.plus_location"

podman run --rm --read-only --network munin-db \
  --secret munin-database-url,type=env,target=DATABASE_URL "$image" migrate
systemctl start munin.service
podman exec nginx-proxy nginx -t
podman exec nginx-proxy nginx -s reload
```

ACME 签发后检查公网 `/livez`、未经认证的 `/admin/` 返回 `401`，以及用管理员凭据打开后台、深链接和管理查询。用服务的容器网络命名空间检查 `/readyz` 返回 `204`。

```sh
curl -fsS https://munin.rua.plus/livez
curl -fsS -u munin https://munin.rua.plus/admin/ -o /dev/null
curl -fsS -u munin 'https://munin.rua.plus/api/admin/v1/projects/arkclash/issues?range=1'
pid=$(podman inspect --format '{{.State.Pid}}' munin)
nsenter -t "$pid" -n curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8081/readyz
```

## 更新

保留上一版的摘要和后台静态资源，备份数据库。拉取新版摘要并用新版镜像执行迁移。更新 `munin.image` 和后台资源，运行 `systemctl daemon-reload`，再重启 `munin.service` 并执行同样的验收。回退应用前确认上一版和已迁移的数据库兼容。
