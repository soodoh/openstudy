#!/usr/bin/env bash
# Scope and gate for .github/workflows/ci.yml.
#   pr-scope <base> <head>         prints app, lint, container and checks (each =<bool>) for $GITHUB_OUTPUT
#   verify <scope result> <job>... each job is Name=<needed>:<result>
set -euo pipefail

# Paths that need the app jobs. ci.yml's push trigger lists the same paths, and that list
# decides which pushes trigger Release. ci-gate.test.ts keeps the two lists in sync.
APP_PATHS=(
	apps/ packages/ tooling/ package.json bun.lock bunfig.toml turbo.json biome.json
	commitlint.config.ts Dockerfile .dockerignore .changeset/ deploy/
	.github/workflows/ci.yml .github/workflows/release.yml
)

# Paths that need the container contract smoke test: everything the image is built from (the
# server runs its startup path from apps/web and packages/ source), the reference Compose file,
# and the smoke harness.
CONTAINER_PATHS=(
	Dockerfile .dockerignore deploy/ package.json bun.lock turbo.json apps/web/ packages/
	tooling/config/src/container-smoke/ tooling/config/scripts/ci-gate.sh .github/workflows/ci.yml
)

# Paths that need the Checks job (typecheck, unit tests, build) without needing the app jobs.
# Unit tests read the docs and root Markdown (docs-links, self-hosting runbook), but Browser and
# Cross-browser don't, and these paths must stay out of APP_PATHS so a docs-only merge never
# triggers Release. :(glob)*.md matches root Markdown only; a bare *.md matches at every depth.
CHECKS_ONLY_PATHS=(docs/ ':(glob)*.md')

# Paths Biome never checks. A PR that changes only these skips lint as well.
UNLINTED_PATHS=(.agents/ .claude/ skills-lock.json LICENSE)

fail() {
	printf 'CI gate: %s\n' "$*" >&2
	exit 1
}

# changed <base> <head> <pathspec>... prints whether the PR diff touches the pathspecs.
changed() {
	local status=0
	git diff --quiet --no-ext-diff --no-renames "$1...$2" -- "${@:3}" || status=$?
	case "$status" in
		0) printf 'false\n' ;;
		1) printf 'true\n' ;;
		*) fail 'could not determine which paths changed' ;;
	esac
}

case ${1:-} in
	pr-scope)
		[[ $# -eq 3 ]] || fail 'usage: ci-gate.sh pr-scope <base> <head>'
		excludes=()
		for path in "${UNLINTED_PATHS[@]}"; do
			excludes+=(":(exclude)$path")
		done
		app=$(changed "$2" "$3" "${APP_PATHS[@]}")
		lint=$(changed "$2" "$3" . "${excludes[@]}")
		container=$(changed "$2" "$3" "${CONTAINER_PATHS[@]}")
		checks=$app
		if [[ $app == false ]]; then
			checks=$(changed "$2" "$3" "${CHECKS_ONLY_PATHS[@]}")
		fi
		printf 'app=%s\nlint=%s\ncontainer=%s\nchecks=%s\n' "$app" "$lint" "$container" "$checks"
		;;
	verify)
		[[ $# -ge 3 ]] || fail 'usage: ci-gate.sh verify <scope result> <name>=<needed>:<result> ...'
		[[ $2 == success ]] || fail "scope job did not succeed (got ${2:-missing})"
		shift 2
		for job in "$@"; do
			name=${job%%=*}
			state=${job#*=}
			needed=${state%%:*}
			result=${state#*:}
			case "$needed" in
				true) expected=success ;;
				false) expected=skipped ;;
				*) fail "scope job did not report whether $name is needed" ;;
			esac
			[[ $result == "$expected" ]] || fail "$name must be $expected (got ${result:-missing})"
		done
		printf 'CI gate: every job finished as its scope required\n'
		;;
	*) fail 'usage: ci-gate.sh {pr-scope|verify} ...' ;;
esac
