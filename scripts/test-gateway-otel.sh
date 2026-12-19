#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
test_dir=$(mktemp -d)
collector_id=
cleanup() {
  if [[ -n "$collector_id" ]]; then docker rm -f "$collector_id" >/dev/null; fi
  rm -rf "$test_dir"
}
trap cleanup EXIT

mkdir -p "$test_dir/var/log/hexybot" "$test_dir/etc/otelcol-contrib"
chmod 755 "$test_dir" "$test_dir/var" "$test_dir/var/log" "$test_dir/var/log/hexybot" "$test_dir/etc" "$test_dir/etc/otelcol-contrib"
cp "$repo_root/deploy/gateway-otel.yaml" "$test_dir/etc/otelcol-contrib/config.yaml"
cat > "$test_dir/etc/otelcol-contrib/test.yaml" <<'YAML'
receivers:
  file_log/gateway:
    start_at: beginning
exporters:
  debug:
    verbosity: detailed
service:
  pipelines:
    logs:
      exporters: [debug]
YAML

cat > "$test_dir/var/log/hexybot/gateway.jsonl" <<'JSONL'
{"event":"gateway.started","port":8484,"repositories":1,"severity":"info","secret":"synthetic-sensitive-value"}
{"event":"gateway.failed","code":"LINKED_REFRESH_FAILED","severity":"error"}
{"event":"gateway.failed","code":"synthetic-sensitive-value"}
{"event":"synthetic-sensitive-value"}
synthetic-sensitive-value
{"event":"draft.attempt.finished","operationId":"synthetic-sensitive-value","result":"published"}
JSONL
(
  cd "$repo_root"
  node --input-type=module <<'JS'
import { gatewayDraftFinished } from "./src/automation/gateway-log.ts";

gatewayDraftFinished("f7769fd0-0aae-4c90-ac2d-adb9cd6b6777", 2, {
  result: "published",
  candidatesChecked: 1,
  publication: { url: "synthetic-sensitive-value" },
  phases: { generating: {
    elapsedMs: 42,
    modelCalls: 1,
    usage: { pricedResponses: 1, estimatedCostUsd: 0.12 },
  } },
});
JS
) 2>> "$test_dir/var/log/hexybot/gateway.jsonl"

collector_id=$(docker create --network none \
  --env HEXYBOT_OTLP_ENDPOINT=https://example.invalid \
  --env HEXYBOT_OTLP_AUTHORIZATION=fixture \
  otel/opentelemetry-collector-contrib:0.167.0 \
  --config=/etc/otelcol-contrib/config.yaml --config=/etc/otelcol-contrib/test.yaml)
docker cp "$test_dir/." "$collector_id:/"
docker start "$collector_id" >/dev/null

for ((attempt=0; attempt<20; attempt++)); do
  docker logs "$collector_id" > "$test_dir/output" 2>&1
  if grep -q 'Body: Str(gateway.started)' "$test_dir/output" &&
     grep -q 'LINKED_REFRESH_FAILED' "$test_dir/output" &&
     grep -q 'Body: Str(draft.attempt.finished)' "$test_dir/output" &&
     grep -Eq 'durationMs: (Int|Double)\(42\)' "$test_dir/output" &&
     grep -Eq 'estimatedCostUsd: Double\(0\.12\)' "$test_dir/output"; then
    if grep -qF 'synthetic-sensitive-value' "$test_dir/output"; then
      echo "Unexpected fixture data in Collector output" >&2
      exit 1
    fi
    echo "Collector emitted the expected gateway and draft events and excluded the fixture data."
    exit 0
  fi
  sleep 1
done
cat "$test_dir/output" >&2
exit 1
