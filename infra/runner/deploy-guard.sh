#!/usr/bin/env bash
# Before each job of the `deploy` runner: refuses a workflow of any ref but `main` and a version tag, so a
# branch that names `sb-deploy` leaves nothing behind for a later deploy to run with its token. It is part
# of the image, owned by root, so a job cannot change it.
case "${GITHUB_REF:-}" in
  refs/heads/main) exit 0 ;;
esac
[[ "${GITHUB_REF:-}" =~ ^refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$ ]] && exit 0
echo "::error::this runner only takes jobs of main and of version tags, not of ${GITHUB_REF:-an unknown ref}"
exit 1
