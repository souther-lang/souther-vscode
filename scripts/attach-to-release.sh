#!/usr/bin/env bash
# Puts a VSIX on the GitHub Release of a tag, and publishes the release only once it holds that
# VSIX with these bytes:
#
#   scripts/attach-to-release.sh <tag> <vsix>
#
# A VSIX the release holds may be the one Open VSX and the Marketplace have, and a package built
# again is other bytes (its zip records when it was made), so an asset is never replaced. Each step
# leaves the release in a state the next run can start from:
#   - no release: a draft one is made for the tag;
#   - no asset of the VSIX's name: this VSIX is uploaded;
#   - the asset is downloaded and has to be these bytes, or this ends with an error and a draft
#     stays a draft;
#   - a draft is published.
# GITHUB_REPOSITORY names the repository, and gh's token has to be able to write releases.
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: $0 <tag> <vsix>" >&2; exit 2; }
tag="$1"
vsix="$2"
repo="${GITHUB_REPOSITORY:?names the repository}"
name="$(basename "$vsix")"
[[ -f "$vsix" ]] || { echo "::error::no VSIX at $vsix" >&2; exit 1; }
# The name is matched as a pattern by gh release download.
[[ "$name" != *[\*\?\[]* ]] || { echo "::error::the VSIX's name $name holds a pattern character" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if gh release view "$tag" --repo "$repo" --json isDraft,assets >"$work/release.json" 2>"$work/view.err"; then
  :
elif grep -q 'release not found' "$work/view.err"; then
  gh release create "$tag" --repo "$repo" --draft --verify-tag --title "$tag" --notes ''
  gh release view "$tag" --repo "$repo" --json isDraft,assets >"$work/release.json"
else
  cat "$work/view.err" >&2
  exit 1
fi

draft="$(jq -r '.isDraft' "$work/release.json")"
held="$(jq -r --arg name "$name" 'any(.assets[]; .name == $name)' "$work/release.json")"

if [[ "$held" != true ]]; then
  gh release upload "$tag" "$vsix" --repo "$repo"
fi

gh release download "$tag" --repo "$repo" --pattern "$name" --dir "$work/held"
if ! cmp -s "$vsix" "$work/held/$name"; then
  echo "::error::the release $tag holds a $name with other bytes than $vsix, and keeps them" >&2
  exit 1
fi

if [[ "$draft" == true ]]; then
  gh release edit "$tag" --repo "$repo" --draft=false
fi
echo "the release $tag is published and holds $name with the bytes of $vsix"
