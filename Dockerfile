# Three stages: build the UI with Node, build the binary with Go (the UI is
# embedded into it), run from a tiny image with no shell. The SQLite driver
# is pure Go, so the binary needs no C library.
FROM node:22-alpine AS ui
WORKDIR /src/web
RUN corepack enable
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

FROM golang:1.26 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=ui /src/web/dist ./web/dist
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -ldflags "-s -w -X main.version=${VERSION}" -o /out/app ./cmd/health-manager
RUN mkdir -p /out/data

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/app /app
# /data is owned by the nonroot user so a new volume mounted there is writable.
COPY --from=build --chown=65532:65532 /out/data /data
# groot's environment (groot/core/config). JWT_SECRET_KEY and ADMIN_AUTH_KEY must be
# set at run time: production refuses to start without them.
ENV APP_ENV=production PORT=3000 DATABASE_URL=/data/prod.db UPLOADS_DIR=/data/uploads
VOLUME /data
EXPOSE 3000
ENTRYPOINT ["/app"]
CMD ["serve"]
