#!/bin/bash
# 대화 기록을 다시 만들고, 개인정보 검사를 통과했을 때만 커밋·푸시한다.
# 직접 돌린다: bash ~/work/study_the_log/sync.sh
cd "$(dirname "$0")" || exit 1
exec 9>.sync.lock
flock -n 9 || { echo "이미 도는 중"; exit 0; }

if ! python3 build.py --check; then
  echo "검사 실패 — 푸시하지 않음 (docs/data 를 이전 상태로 되돌림)"
  git checkout -q -- docs/data
  git clean -qf docs/data
  exit 1
fi
git add -A docs/data
if git diff --cached --quiet; then echo "바뀐 것 없음"; exit 0; fi
git commit -q -m "대화 기록 갱신 $(date '+%F %T')" && git push -q && echo "푸시 완료"
