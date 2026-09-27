# Obsyncian task runner. CI invokes ONLY these targets; use them locally too.
.DEFAULT_GOAL := help
.PHONY: help install lint typecheck test test-integration build security check ci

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

security: ## Trivy filesystem scan (dependency vulns + secrets)
	trivy fs --scanners vuln,secret --severity CRITICAL,HIGH \
		--ignore-unfixed --exit-code 1 --ignorefile .trivyignore .

check: lint typecheck test build ## Fast local/CI gate (no docker, no external tools)

ci: check security ## Full pipeline gate (mirrors CI)
