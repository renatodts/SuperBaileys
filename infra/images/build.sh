#!/usr/bin/env bash
# Builds the four images of a version for installs that do not compile (AD-103): <prefix><app>:<version>
# for api, worker, wa-gateway and web. Nothing is pushed here: see publish.sh.
# The code is compiled here and not in Docker: the Docker of the test runner has 1 GiB of memory (AD-091),
# too little for the panel's build. The root Dockerfile still makes the images: its stage `build` is
# replaced by a folder with the same files, so both ways give the same content.
# Run it after `pnpm install`, on Linux x86-64 with the Node of the images.
# Env: VERSION (v1.2.3, shown in Admin and /health), PREFIX, SHA (the commit), SOURCE (repository address).
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${VERSION:?}" "${PREFIX:?}" "${SHA:?}" "${SOURCE:?}"
[ "$(uname -sm)" = "Linux x86_64" ] || { echo "::error::the images are for Linux x86-64, build them there" >&2; exit 1; }

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
pnpm turbo run build --filter=@superbaileys/api --filter=@superbaileys/worker \
  --filter=@superbaileys/wa-gateway --filter=@superbaileys/web
for app in api worker wa-gateway; do
  pnpm deploy --legacy --filter="@superbaileys/$app" --prod "$stage/out/$app"
  mkdir -p "$stage/repo/apps/$app"
  cp -a "apps/$app/dist" "apps/$app/package.json" "$stage/repo/apps/$app/"
done
mkdir -p "$stage/repo/apps/web/.next" "$stage/install"
cp -a apps/web/.next/standalone apps/web/.next/static "$stage/repo/apps/web/.next/"

cp -a infra/install/. CHANGELOG.md "$stage/install/"

for app in api worker wa-gateway web; do
  docker buildx build --load --provenance=false --build-context "build=$stage" --target "$app" -t "superbaileys-build:$app" .
  # The version and the labels go on top, so the layers below stay the same from one version to the next.
  # The source label links the package to the repository on GitHub.
  # The api also carries the files of the install, so who can pull the images has everything.
  top="FROM superbaileys-build:$app
ENV APP_VERSION=$VERSION"
  [ "$app" != api ] || top="$top
COPY docker-compose.yml .env.example README.md CHANGELOG.md superbaileys.sh /install/"
  docker buildx build --load --provenance=false -t "$PREFIX$app:$VERSION" \
    --label "org.opencontainers.image.source=$SOURCE" \
    --label "org.opencontainers.image.revision=$SHA" \
    --label "org.opencontainers.image.version=$VERSION" \
    --label "org.opencontainers.image.licenses=Apache-2.0" \
    -f - "$stage/install" <<< "$top"
done
