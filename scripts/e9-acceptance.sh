#!/usr/bin/env bash
# Approved at a88152d. Review changes to these snapshots together with the test diff.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
node_files=()
browser_files=()
bad=0
while read -r blob path; do
  if [[ ! -f "$path" || -L "$path" || "$(git hash-object -- "$path")" != "$blob" ]]; then
    echo "::error file=$path::E9 baseline missing or changed. Review against a88152d before updating the snapshot."
    bad=1
  fi
  case "$path" in
    tests/browser/*) browser_files+=("$path");;
    tests/*) node_files+=("$path");;
  esac
done <<'BASELINE'
98b2f9b9661cca1d9140d821e887c6c9d677f502 db/migrations/051_e9_drafts_idempotency.sql
37b431917b4971278c1f94c63d0e8f668642220e tests/browser/e9_drafts_idempotency.spec.ts
8a2ad53c6b9e34e5f96d3faf59be0eff1c30b001 tests/browser/e9_merge_retry_key.spec.ts
42cc1058be043685fb8993ce18918cba966668f1 tests/browser/e9_r23_01_09_12.spec.ts
65df50d1879dfd5e099774e11ce67f07c741aa99 tests/browser/e9_r23_dual_scope_merge_concurrency.spec.ts
fbb4957f6acd2880d625c49929b6b54a070465e9 tests/browser/e9_r23_original_01_09_12.spec.ts
52694d1b194a9b181a25ea428f04112d49ae9d0c tests/e9_drafts_idempotency_regression.test.ts
c01f605e86798cb5be77bbb2b8adfa89b687f4c9 tests/e9_r23_atomic_10_11.test.ts
19e831532c347053b5997bfdac470af9993588ac tests/e9_r23_dual_scope_audit.test.ts
74585c97c5cc3737f4b8a0f906680cf02aba2fbe tests/e9_r23_original_10_11.test.ts
BASELINE
(( bad == 0 )) || exit 1
case "${1:-check}" in
  check) echo 'E9 baseline intact (9 test files + migration 051)' ;;
  node)
    node --import tsx --test --test-reporter=tap "${node_files[@]}" | tee e9-node.tap
    grep -qx '# pass 14' e9-node.tap
    grep -qx '# tests 14' e9-node.tap
    ;;
  browser)
    node_modules/.bin/playwright test "${browser_files[@]}" --workers=2 --retries=0 --trace=retain-on-failure --reporter=json > e9-browser.json
    node --input-type=module <<'JS'
import {readFileSync} from 'node:fs';
const report = JSON.parse(readFileSync('e9-browser.json', 'utf8'));
const cases = [];
function visit(suite) {
  for (const spec of suite.specs || []) {
    for (const test of spec.tests) {
      const label = spec.file + ' ' + spec.title;
      if (test.results.length !== 1 || test.results[0].status !== 'passed') throw Error(label);
      cases.push(label);
    }
  }
  for (const child of suite.suites || []) visit(child);
}
visit(report);
if (new Set(cases).size !== 30 || cases.length !== 30) throw Error('Expected 30 distinct E9 browser passes');
console.log(cases.join('\n'));
JS
    ;;
  *) exit 2 ;;
esac
