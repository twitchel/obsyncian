# VadeVault task runner. CI invokes ONLY these targets; use them locally too.
.DEFAULT_GOAL := help
.PHONY: help install lint typecheck test test-integration build check-bundle security check ci version release-check release-compat release

help: ## List available targets
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| sort \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'

install: ## Install dependencies (CI-reproducible)
	npm ci

lint: ## Lint src and tests with ESLint
	npm run lint

typecheck: ## Type-check with tsc (no emit)
	npm run typecheck

test: ## Run unit tests (network-free)
	npm test

test-integration: ## Run integration tests (needs docker CouchDB / COUCH_URL)
	npm run test:integration

build: ## Produce the production bundle (main.js)
	npm run build

check-bundle: ## Fail if main.js requires a module absent on mobile
	node scripts/check-bundle.mjs main.js

security: ## Trivy filesystem scan (dependency vulns + secrets)
	trivy fs --scanners vuln,secret --severity CRITICAL,HIGH \
		--ignore-unfixed --exit-code 1 --ignorefile .trivyignore .

check: lint typecheck test build check-bundle ## Fast local/CI gate (no docker, no external tools)

ci: check security ## Full pipeline gate (mirrors CI)

version: ## Bump manifest/package/versions.json: make version BUMP=patch|minor|major|X.Y.Z
	@test -n "$(BUMP)" || { echo "usage: make version BUMP=patch|minor|major|X.Y.Z"; exit 1; }
	node scripts/version.mjs $(BUMP)

release-check: ## Verify the version files match a tag: make release-check TAG=X.Y.Z
	@test -n "$(TAG)" || { echo "usage: make release-check TAG=X.Y.Z"; exit 1; }
	node scripts/version.mjs --check $(TAG)

release-compat: ## Print the "Compatible with" line from manifest.json and compat.json
	@node scripts/compat-line.mjs

# gh puts --notes first, then a blank line, then the generated notes.
release: release-check release-compat ci ## Create the GitHub release for TAG (CI runs this; needs gh and GH_TOKEN)
	gh release create "$(TAG)" --title "$(TAG)" --verify-tag --generate-notes \
		--notes "$$(node scripts/compat-line.mjs)" \
		main.js manifest.json $(wildcard styles.css)
