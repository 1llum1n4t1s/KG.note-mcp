#!/usr/bin/env bash
# Run the e2e tests against the dev account's file session, to notice changes
# on note.com early. Never runs on the keyring (production) session.
#
# Usage:
#   NOTE_MCP_E2E_DEV_USER=<dev urlname> scripts/run_e2e_dev.sh [DATA_DIR] [bun test args...]
#
#   DATA_DIR                The dev session's data directory. Defaults to $NOTE_MCP_DATA_DIR.
#   NOTE_MCP_E2E_DEV_USER   The dev account's urlname. The run stops unless the
#                           session in DATA_DIR belongs to this account.
#
# "-t <name>" runs only the tests with that text in their names, such as the
# name of a file in tests/e2e ("-t embed_api").
#
# The output is also written to DATA_DIR/e2e-logs/e2e-<timestamp>.log.
# The exit code is the one of the tests. It is not 0 if there are none to run.

set -euo pipefail
unset CDPATH

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fail() {
  echo "run_e2e_dev.sh: $*" >&2
  exit 2
}

if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then
  data_dir="$1"
  shift
else
  data_dir="${NOTE_MCP_DATA_DIR:-}"
fi

[ -n "$data_dir" ] || fail "開発用のデータディレクトリを引数か NOTE_MCP_DATA_DIR で指定してください"
[ -d "$data_dir" ] || fail "データディレクトリがありません: $data_dir"
data_dir="$(cd "$data_dir" && pwd)"
[ -n "${NOTE_MCP_E2E_DEV_USER:-}" ] || fail "開発用アカウントのユーザー名を NOTE_MCP_E2E_DEV_USER で指定してください"

export USE_FILE_SESSION=1
export NOTE_MCP_DATA_DIR="$data_dir"

cd "$ROOT"

if ! session_user="$(bun --no-env-file -e '
import { SessionManager } from "./src/auth/session.ts";
const session = await new SessionManager().load();
if (session === null) {
  console.error("セッションがありません");
  process.exit(1);
}
console.log(session.username);
')"; then
  fail "セッションを読めませんでした: $data_dir"
fi

if [ "$session_user" != "$NOTE_MCP_E2E_DEV_USER" ]; then
  fail "セッションのユーザー（$session_user）が NOTE_MCP_E2E_DEV_USER（$NOTE_MCP_E2E_DEV_USER）と違うため、走らせません"
fi
echo "e2e を走らせるアカウント: $session_user（$data_dir）"

log_dir="$data_dir/e2e-logs"
mkdir -p "$log_dir"
log_file="$log_dir/e2e-$(date +%Y%m%d-%H%M%S).log"

set +e
NOTE_MCP_RUN_E2E=1 bun --no-env-file test ./tests/e2e "$@" 2>&1 | tee "$log_file"
status=${PIPESTATUS[0]}
set -e

echo "ログ: $log_file（終了コード $status）"
exit "$status"
