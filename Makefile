# groot-go's own Makefile. The shared targets live in groot.mk (synced to
# every project); a project's Makefile sets APP and includes it, like this.
APP := health-manager
include groot.mk

.PHONY: help build test run dev clean docker

help: ## list targets
	@grep -hE '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-15s %s\n", $$1, $$2}'

build: web go-build ## build the UI, then the binary into bin/

test: go-vet go-test ## vet and test Go, typecheck the UI
	$(PNPM) --dir web typecheck

run: ## run the server on :3000 (data/dev.db)
	go run ./cmd/$(APP) serve

dev: ## the Go server and the Vite dev server together: open http://localhost:5173
	@trap 'kill 0' INT TERM; \
	$(MAKE) --no-print-directory run & \
	$(MAKE) --no-print-directory web-dev & \
	wait

clean:
	rm -rf bin
	find web/dist -mindepth 1 ! -name .gitkeep -exec rm -rf {} +

docker: ## build the container image
	docker build --build-arg VERSION=$(VERSION) -t $(APP):$(VERSION) .
