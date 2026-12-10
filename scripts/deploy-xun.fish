#!/usr/bin/env fish

argparse h/help b/build-only -- $argv; or exit 2
if set -q _flag_help
    printf '%s\n' \
        '用法：fish scripts/deploy-xun.fish [--build-only]' \
        '在本机构建并验收 Linux amd64 镜像和后台，再通过 SSH 部署到 xun。' \
        '默认使用 RsProxy 和 npmmirror。CN_MIRROR=false 使用上游源。' \
        '--build-only 只构建和验收，保留本机镜像及 web/dist。'
    exit 0
end
if set -q argv[1]
    echo '不接受位置参数，见 --help。' >&2
    exit 2
end

set -l mirror true
if set -q CN_MIRROR[1]
    set mirror "$CN_MIRROR"
end
if not contains -- "$mirror" true false
    echo 'CN_MIRROR 须为 true 或 false。' >&2
    exit 2
end

set -l root (path resolve (status dirname)/..)
cd "$root"; or exit 1
set -lx DOCKER_CONTEXT default
set -lx DOCKER_HOST ''
set -lx BUILDX_BUILDER default

if not set -q _flag_build_only
    set -l changes (git status --porcelain); or exit 1
    if set -q changes[1]
        echo '请先提交工作区的改动，再部署。' >&2
        exit 1
    end
    ssh -o BatchMode=yes -o ConnectTimeout=10 xun 'test "$(id -u)" = 0 && test "$(uname -m)" = x86_64 && podman network exists nginx-proxy'; or exit 1
end

set -l app_version (python3 -c 'import tomllib; print(tomllib.load(open("Cargo.toml", "rb"))["package"]["version"])'); or exit 1
if not string match -rq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' -- "$app_version"
    echo 'Cargo.toml 的版本号无法用作镜像标签。' >&2
    exit 1
end
set -l revision (git rev-parse HEAD); or exit 1
set -l image "munin:xun-$app_version-"(string sub -l 12 -- "$revision")
set -l registry https://registry.npmjs.org
if test "$mirror" = true
    set registry https://registry.npmmirror.com
end

printf '构建 %s，CN_MIRROR=%s\n' "$image" "$mirror"
docker build --platform linux/amd64 --tag "$image" --build-arg "CN_MIRROR=$mirror" \
    --label 'org.opencontainers.image.source=https://github.com/VOD-Studio/munin' \
    --label "org.opencontainers.image.revision=$revision" \
    --label "org.opencontainers.image.version=$app_version" .; or exit 1
begin
    cd web; and bun install --frozen-lockfile --registry "$registry"; and bun run build
end; set -l build_status $status
cd "$root"; or exit 1
test $build_status -eq 0; or exit $build_status
python3 scripts/smoke-container.py "$image"; or exit 1
if set -q _flag_build_only
    printf '本机构建通过。镜像 %s，后台 web/dist。\n' "$image"
    exit 0
end

set -l bundle (mktemp -d -t munin-deploy.XXXXXXXX); or exit 1
function remove_local_bundle --on-event fish_exit --inherit-variable bundle
    rm -r -- "$bundle"
end
docker image save --platform linux/amd64 --output "$bundle/image.tar" "$image"; or exit 1
# Podman identifies the imported image by its config digest.
set -l image_id (python3 -c '
import hashlib, json, sys, tarfile
with tarfile.open(sys.argv[1], "r:") as archive:
    (manifest,) = json.load(archive.extractfile("manifest.json"))
    config = archive.extractfile(manifest["Config"]).read()
    print("sha256:" + hashlib.sha256(config).hexdigest())
' "$bundle/image.tar"); or exit 1
gzip -- "$bundle/image.tar"; or exit 1
tar -C web/dist -czf "$bundle/admin.tar.gz" .; or exit 1
cp deploy/xun/*.container deploy/xun/*.volume deploy/xun/*.network deploy/xun/*.conf \
    deploy/xun/init-db.sh deploy/xun/apply-local.sh "$bundle/"; or exit 1
printf '%s\n' "$image_id" > "$bundle/image-id"; or exit 1
begin
    cd "$bundle"; and sha256sum -- image.tar.gz admin.tar.gz image-id > SHA256SUMS
end; set -l checksum_status $status
cd "$root"; or exit 1
test $checksum_status -eq 0; or exit $checksum_status

set -l staging (ssh -o BatchMode=yes xun 'install -d -m 0700 /root/docker/munin && mktemp -d /root/docker/munin/.incoming.XXXXXXXX'); or exit 1
if not string match -rq '^/root/docker/munin/\.incoming\.[[:alnum:]]{8}$' -- "$staging"
    echo 'xun 返回了无效的暂存路径。' >&2
    exit 1
end
function remove_remote_bundle --on-event fish_exit --inherit-variable staging
    ssh -o BatchMode=yes xun "rm -rf -- '$staging'"
end
scp -q -o BatchMode=yes "$bundle"/* "xun:$staging/"; or exit 1
ssh -o BatchMode=yes xun "bash '$staging/apply-local.sh' '$staging'"; or exit 1
