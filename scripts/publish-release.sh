#!/usr/bin/env bash
set -euo pipefail

tag=${GITHUB_REF_NAME:?}
revision=$(git rev-parse HEAD)
if gh release view "$tag" --json tagName >/dev/null; then
    printf 'Release %s already exists.\n' "$tag"
    exit 0
fi

image="ghcr.io/${GITHUB_REPOSITORY,,}"
printf '%s' "$GH_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
docker image load --input artifacts/image/munin-image.tar
docker image tag munin:ci "$image:$tag"
docker image push "$image:$tag"
digest=$(docker buildx imagetools inspect "$image:$tag" --format '{{.Manifest.Digest}}')
[[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]

mkdir -p release
cp artifacts/admin/munin-admin.tar.gz "release/munin-admin-$tag.tar.gz"
gzip -n -c artifacts/image/munin-image.tar > "release/munin-linux-amd64-$tag.tar.gz"
printf '%s@%s\n' "$image" "$digest" > release/image.txt
(cd release && sha256sum -- ./*.tar.gz image.txt > SHA256SUMS)

previous=$(git describe --tags --abbrev=0 --match 'v[0-9]*' "$revision^" 2>/dev/null || true)
range=$revision
if [[ -n $previous ]]; then
    range="$previous..$revision"
fi
{
    printf '## 容器镜像\n\n`%s:%s`（Linux amd64）\n\n`%s@%s`\n' "$image" "$tag" "$image" "$digest"
    printf '\n容器归档、后台预览静态资源和 SHA-256 校验文件见附件。\n\n## 变更\n\n'
    git log --reverse --no-merges --format='- %s (`%h`)' "$range"
} > release-notes.md

options=()
if [[ $tag == *-* ]]; then
    options+=(--prerelease)
fi
gh release create "$tag" --verify-tag --title "Munin $tag" --notes-file release-notes.md \
    "${options[@]}" release/image.txt release/SHA256SUMS release/*.tar.gz
