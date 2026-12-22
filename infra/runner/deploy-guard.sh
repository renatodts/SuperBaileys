#!/usr/bin/env bash
# Before each job of the `deploy` runner: fails the job of any ref but `main` and a version tag before its
# first step, so a branch that names `sb-deploy` by mistake leaves nothing for a later deploy, which has a
# token. Steps marked `always()` or `failure()` still run. It is part of the image, owned by root.
case "${GITHUB_REF:-}" in
  refs/heads/main) exit 0 ;;
esac
[[ "${GITHUB_REF:-}" =~ ^refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$ ]] && exit 0
echo "::error::this runner only takes jobs of main and of version tags, not of ${GITHUB_REF:-an unknown ref}"
exit 1
