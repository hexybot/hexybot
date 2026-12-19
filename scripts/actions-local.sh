#!/usr/bin/env bash
set -eu
fixture="$PWD/scripts/actions-fixture"
actionlint "$fixture/.github/workflows/fixture.yml"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -R "$fixture" "$tmp/repo"
cd "$tmp/repo"
git init -q --object-format=sha1 -b main
git add .
git -c user.name=fixture -c user.email=fixture@example.invalid commit -qm baseline
echo '{"pull_request":{"base":{"ref":"main"}}}' > "$tmp/event.json"
export DOCKER_HOST="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}"
run_fixture() {
  act pull_request -e "$tmp/event.json" --no-cache-server --container-daemon-socket - \
    -P ubuntu-latest=node:24-bookworm-slim
}
echo candidate >source.txt
if run_fixture >"$tmp/red" 2>&1 || ! grep -Fq 'Failure - Main grep -Fxq repaired source.txt' "$tmp/red"; then
  cat "$tmp/red"
  exit 1
fi
echo repaired >source.txt
run_fixture
