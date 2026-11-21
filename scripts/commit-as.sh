#!/usr/bin/env bash
# Usage: scripts/commit-as.sh <A|B> "<subject>" [body-file-or-text] -- [paths...]
# Commits as the given alias, pushes as that GitHub account, restores the default account.
set -euo pipefail
alias="$1"; subject="$2"; shift 2
body=""
if [[ $# -gt 0 && "$1" != "--" ]]; then body="$1"; shift; fi
if [[ $# -gt 0 && "$1" == "--" ]]; then shift; fi
case "$alias" in
  A) login="Krishil-Parikh"; email="160652475+Krishil-Parikh@users.noreply.github.com" ;;
  B) login="krishamaisheri"; email="160758063+krishamaisheri@users.noreply.github.com" ;;
  *) echo "alias must be A or B" >&2; exit 2 ;;
esac
if [[ $# -gt 0 ]]; then git add -- "$@"; fi
if git diff --cached --quiet; then echo "nothing staged" >&2; exit 1; fi
msg="$subject"
[[ -n "$body" ]] && msg="$msg"$'\n\n'"$body"
msg="$msg"$'\n\n'"Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
git -c user.name="$login" -c user.email="$email" commit -q -m "$msg"
gh auth switch -u "$login" >/dev/null 2>&1
branch="$(git rev-parse --abbrev-ref HEAD)"
push_ok=0
for i in 1 2 3; do
  if git push -q -u origin "$branch" 2>&1; then push_ok=1; break; fi
  sleep 2
done
gh auth switch -u Krishil-Parikh >/dev/null 2>&1
[[ $push_ok == 1 ]] || { echo "push failed" >&2; exit 1; }
echo "[$alias:$login] $(git log -1 --format='%h %s')"
