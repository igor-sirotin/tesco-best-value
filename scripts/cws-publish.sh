#!/usr/bin/env bash
# Uploads a zip to an existing Chrome Web Store item and submits it for review (CWS API v2).
# Usage: CWS_TOKEN=... CWS_PUBLISHER_ID=... CWS_ITEM_ID=... scripts/cws-publish.sh <zip> [DEFAULT_PUBLISH|STAGED_PUBLISH]
# CWS_TOKEN is an OAuth access token with scope https://www.googleapis.com/auth/chromewebstore.
set -euo pipefail

zip="$1"
publish_type="${2:-DEFAULT_PUBLISH}"
: "${CWS_TOKEN:?}" "${CWS_PUBLISHER_ID:?}" "${CWS_ITEM_ID:?}"

base="https://chromewebstore.googleapis.com"
item="publishers/${CWS_PUBLISHER_ID}/items/${CWS_ITEM_ID}"
# On an HTTP error, print the API's error body (curl keeps it with --fail-with-body) before failing.
# The body goes through a file: on stdout, curl would put the body of every retried attempt before the last one.
body="$(mktemp)"
trap 'rm -f "$body"' EXIT
# The token goes in through a file descriptor, out of the process list.
api() {
  curl -sS --fail-with-body --retry 3 -o "$body" -H @<(printf 'Authorization: Bearer %s' "$CWS_TOKEN") "$@" || { cat "$body" >&2; return 1; }
  cat "$body"
}

echo "Uploading $zip"
res="$(api -X POST -H 'Content-Type: application/zip' --data-binary "@${zip}" "${base}/upload/v2/${item}:upload")"
echo "$res"
state="$(jq -r '.uploadState // empty' <<<"$res")"

# Large uploads can finish asynchronously.
for _ in $(seq 1 30); do
  [ "$state" = "IN_PROGRESS" ] || [ "$state" = "UPLOAD_IN_PROGRESS" ] || break
  sleep 10
  state="$(api "${base}/v2/${item}:fetchStatus" | jq -r '.lastAsyncUploadState // empty')"
  echo "upload state: $state"
done
[ "$state" = "SUCCEEDED" ] || { echo "Upload did not succeed: ${state:-unknown}" >&2; exit 1; }

echo "Submitting for review ($publish_type)"
res="$(api -X POST -H 'Content-Type: application/json' \
  -d "{\"publishType\":\"${publish_type}\"}" "${base}/v2/${item}:publish")"
echo "$res"
jq -e '.warningInfo.warnings // [] | length == 0' <<<"$res" >/dev/null || echo "::warning::CWS returned warnings, see above"

status="$(api "${base}/v2/${item}:fetchStatus")"
echo "$status"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Chrome Web Store"
    echo
    echo "| | state | version |"
    echo "| --- | --- | --- |"
    jq -r '["submitted", .submittedItemRevisionStatus], ["published", .publishedItemRevisionStatus]
      | select(.[1] != null)
      | "| \(.[0]) | \(.[1].state) | \(.[1].distributionChannels[0].crxVersion // "") |"' <<<"$status"
  } >>"$GITHUB_STEP_SUMMARY"
fi
