# The container image of the hosted entry (packages/host/src/main.ts):
# `just container-image` builds it on this machine, and pushes it nowhere.
# docs/deploy.md says how a deployment runs it.
#
# - Bun is the version that the tests run on, by its tag and by the digest
#   of its index (amd64 and arm64). To change it, change both, and run
#   `just full` on the same version.
# - The layout is the repository's, since the entry reads the schema's files
#   by their path from its own. `.dockerignore` says which files get in.
# - The packages are those of `bun.lock`, only for the entry and with no
#   development package.
# - The entry is process 1 (no shell before it), so a SIGTERM reaches it. It
#   runs as a user that is not root and owns no file here, and it writes no
#   file: the file system may be read-only.
# - The config is the entry's one argument, the path of a file, or the
#   variable EVERCHAT_HOST_CONFIG, its JSON. The image holds neither, and no
#   secret.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS bun

FROM bun AS install
WORKDIR /everchat
COPY . .
RUN bun install --frozen-lockfile --production --filter @everchat/host

FROM bun
WORKDIR /everchat
COPY --from=install /everchat ./
# Bun's cache of compiled sources would be a write.
ENV NODE_ENV=production BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
USER 1000:1000
ENTRYPOINT ["bun", "packages/host/src/main.ts"]
