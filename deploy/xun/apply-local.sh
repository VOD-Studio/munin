#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

cd "${1:?missing staging directory}"
sha256sum --check --strict SHA256SUMS
exec 9>/root/docker/munin/deploy.lock
flock -w 60 9

image=$(cat image-id)
[[ $image =~ ^sha256:[a-f0-9]{64}$ ]]
podman load --input image.tar.gz
podman image exists "$image"
podman image tag "$image" "localhost/munin:deploy-${image#sha256:}"

quadlet=/etc/containers/systemd
override_dir="$quadlet/munin.container.d"
override="$override_dir/10-local-image.conf"
settings=/etc/munin
proxy=/root/docker/nginx-proxy
admin="$proxy/html/munin/admin"
socket_dir="$proxy/html/munin/.admin-api"
admin_api=/api/admin/v1/projects/arkclash/issues
vhost="$proxy/vhost.d/munin.rua.plus"
location="$proxy/vhost.d/munin.rua.plus_location"
auth="$proxy/vhost.d/.munin.htpasswd"
password_file="$settings/admin-password"

printf '[Container]\nImage=%s\nPull=never\n' "$image" > local-image.conf
mkdir -p validation/munin.container.d admin-assets
cp munin.container munin-db.container munin-db.volume munin.network validation/
cp local-image.conf validation/munin.container.d/10-local-image.conf
QUADLET_UNIT_DIRS="$PWD/validation" /usr/lib/systemd/system-generators/podman-system-generator --dryrun > quadlet.txt
grep -qF -- "$image" quadlet.txt
tar --no-same-owner -xzf admin.tar.gz -C admin-assets
test -s admin-assets/index.html
test -d admin-assets/assets
admin_asset=$(sed -n 's/.*src="\(\/admin\/assets\/[^" ]*\.js\)".*/\1/p' admin-assets/index.html)
[[ -n $admin_asset ]]
chmod -R u=rwX,go=rX admin-assets/assets

nginx_gid=$(podman exec nginx-proxy id -g nginx)
install -d -m 0755 "$proxy/html/munin"
install -d -m 2750 -o 65532 -g "$nginx_gid" "$socket_dir"
install -d -m 0700 "$settings"
if ! podman secret exists munin-db-super-password; then
    openssl rand -hex 32 | tr -d '\n' | podman secret create munin-db-super-password -
fi
if ! podman secret exists munin-db-app-password; then
    openssl rand -hex 32 | tr -d '\n' | podman secret create munin-db-app-password -
fi
if ! podman secret exists munin-database-url; then
    app_password=$(podman secret inspect --showsecret --format '{{.SecretData}}' munin-db-app-password)
    printf 'postgres://munin:%s@postgres:5432/munin' "$app_password" | podman secret create munin-database-url -
    unset app_password
fi
if [[ ! -s $auth ]]; then
    if [[ ! -s $password_file ]]; then
        openssl rand -hex 24 > "$password_file"
    fi
    hash=$(openssl passwd -6 -stdin < "$password_file")
    printf 'munin:%s\n' "$hash" > htpasswd
    install -m 0640 -g "$nginx_gid" htpasswd "$auth"
fi

install -m 0755 init-db.sh "$settings/init-db.sh"
install -m 0644 munin.network munin-db.volume munin-db.container "$quadlet/"
systemctl daemon-reload
systemctl start munin-db.service

was_running=false
if systemctl is-active --quiet munin.service; then
    was_running=true
    install -d -m 0700 /root/docker/munin/backups
    backup=$(mktemp /root/docker/munin/backups/pre-deploy-XXXXXXXX.dump)
    podman exec munin-db pg_dump --username postgres --format custom munin > "$backup"
    printf '数据库备份：%s\n' "$backup"
fi

podman run --rm --pull=never --read-only --network munin-db \
    --secret munin-database-url,type=env,target=DATABASE_URL "$image" migrate

wait_ready() {
    local pid status
    for _ in {1..30}; do
        pid=$(podman inspect --format '{{.State.Pid}}' munin 2>/dev/null) || pid=0
        if [[ $pid =~ ^[1-9][0-9]*$ ]]; then
            status=$(nsenter -t "$pid" -n curl --noproxy '*' -fsS --max-time 4 \
                -o /dev/null -w '%{http_code}' http://127.0.0.1:8081/readyz 2>/dev/null) || true
            [[ $status != 204 ]] || return 0
        fi
        sleep 1
    done
    return 1
}

install -d -m 0755 "$override_dir" "$admin/assets"
files=("$quadlet/munin.container" "$override" "$vhost" "$location" "$admin/index.html")
mkdir previous
for i in "${!files[@]}"; do
    if [[ -f ${files[i]} ]]; then cp -p -- "${files[i]}" "previous/$i"; fi
done
restore_on_error() {
    local code=$?
    trap - ERR
    for i in "${!files[@]}"; do
        if [[ -f previous/$i ]]; then
            cp -p -- "previous/$i" "${files[i]}" || true
        else
            rm -f -- "${files[i]}" || true
        fi
    done
    systemctl daemon-reload || true
    if podman exec nginx-proxy nginx -t; then podman exec nginx-proxy nginx -s reload || true; fi
    if $was_running && systemctl restart munin.service && wait_ready; then
        printf '部署失败，上一版已恢复就绪。\n' >&2
    else
        systemctl stop munin.service || true
        printf '部署失败，数据库及备份保留在 xun。\n' >&2
    fi
    exit "$code"
}
trap restore_on_error ERR

cp -a admin-assets/assets/. "$admin/assets/"
install -m 0644 admin-assets/index.html "$admin/.next-index.html"
mv -fT "$admin/.next-index.html" "$admin/index.html"
install -m 0644 munin.rua.plus.conf "$vhost"
install -m 0644 munin.rua.plus_location.conf "$location"
install -m 0644 munin.container "$quadlet/"
install -m 0644 local-image.conf "$override"
systemctl daemon-reload
systemctl restart munin.service
wait_ready
curl --noproxy '*' --unix-socket "$socket_dir/munin.sock" --max-time 5 -fsS -o /dev/null \
    "http://localhost$admin_api?range=1"
podman exec nginx-proxy nginx -t
podman exec nginx-proxy nginx -s reload

https=(--noproxy '*' --resolve munin.rua.plus:443:127.0.0.1 --max-time 5 -sS -o /dev/null)
for _ in {1..60}; do
    if curl "${https[@]}" --fail https://munin.rua.plus/livez 2>/dev/null; then break; fi
    sleep 2
done
curl "${https[@]}" --fail https://munin.rua.plus/livez
status=$(curl "${https[@]}" -w '%{http_code}' https://munin.rua.plus/admin/)
[[ $status == 401 ]]
status=$(curl "${https[@]}" -w '%{http_code}' "https://munin.rua.plus$admin_api")
[[ $status == 401 ]]
if [[ -s $password_file ]]; then
    { printf 'machine munin.rua.plus login munin password '; cat "$password_file"; } > admin.netrc
    curl "${https[@]}" --fail --netrc-file admin.netrc https://munin.rua.plus/admin/issues
    curl "${https[@]}" --fail --netrc-file admin.netrc "https://munin.rua.plus$admin_asset"
    content_type=$(curl "${https[@]}" --fail --netrc-file admin.netrc -w '%{content_type}' \
        "https://munin.rua.plus$admin_api?range=1")
    [[ $content_type == application/json* ]]
    printf '后台凭据：xun:%s（用户 munin）\n' "$password_file"
fi
trap - ERR
printf 'Munin 已部署。镜像 %s，HTTPS 和数据库就绪检查通过。\n' "$image"
