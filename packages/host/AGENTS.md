`packages/host/` (`@everchat/host`): the hosted entry, the host
(`@everchat/server`) on the store on MariaDB (`@everchat/mariadb`), for a
deployment; and the stack of a host's chat, which `everchat serve` of
`@everchat/local` shares. The root `AGENTS.md` holds the rules for every
file, and says why the package is there ("Be modular").

## Files and entries

- `./stack` (`packages/host/src/stack.ts`): `hostedStack(options)`, the
  stack of a host's chat as a function of a store (the hosted set of
  functions, the bounds of one program, the cap of one answer, the hub);
  the caller gives the wire (`wire`) and the program of the sandbox's
  worker (`worker`). `WORKER`, the hosted entry's worker program, next to
  it; `LIMITS`, the host's two limits that are needed before the host is
  made (the hub, the store). Its tests: `src/stack.test.ts`, over SQLite
  and a fake wire.
- `packages/host/src/main.ts` (no entry): the hosted entry, run by
  `just host <config>` from the source (`bun packages/host/src/main.ts
  <config>`); not in the executable `everchat`. Its head comment says its
  config, its environment, its start, what it prints, and its end. Its
  tests: `src/main.test.ts` (no server), and `tests/hosted.test.ts`.
- `packages/host/src/worker.ts`: the program of the sandbox's worker thread
  of the hosted entry (`WORKER`).
- `packages/host/tests/hosted.test.ts`: the hosted entry end to end, as a
  process, on a private MariaDB server: a keyed send, a restart and the
  replay with two tenants, each reply its own; two processes on one schema;
  the guard lost (root kills the first host's guard connection: the first
  says so and exits with code 1, a second starts); a port that is taken. It
  is a file of the MariaDB tier (`mariadb_more` of the `justfile`), and it
  skips with no `EVERCHAT_MARIADB`. `just alone
  packages/host/tests/hosted.test.ts` runs it on the servers of the depth;
  `just land` runs it so when `packages/host` is reached.

## Its imports

It may import the core, `server`, `mariadb`, `openai`, `codemode` and
`mcp`, `effect` and `@effect/platform-bun`; not `local` and not `wakeups`
(`tools/graph.ts`, the row of `@everchat/host`). Of the built-in modules
its files take `node:net` (the check of an IP address) and `node:os` (the
host's name of a launch). Its tests import `@everchat/local/testing` and
`@everchat/sqlite`, development packages. `local` imports only `./stack`,
and no file of `local` reaches `packages/mariadb/` (local's row of
`tools/graph.ts`).

## The hosted entry

- Its config file (JSON, `Schema`, no field more): `store` (the config of
  `@everchat/mariadb/config`), `listen` (`host`, `port`) and `origins`.
  `listen.host` is a host's name (labels of letters, digits and `-`, as
  DNS has them) or an IP address, IPv6 with no zone, and nothing else:
  no user, no password, no port, no scheme, no path. A fault names the
  field, never the value.
- Its environment, each variable deleted once read:
  `EVERCHAT_MARIADB_USER`, `EVERCHAT_MARIADB_PASSWORD` (the store's
  `Credentials`, until AWS Secrets Manager), `EVERCHAT_HOST_SECRET` (the
  secret of tokens, hex, 32 bytes at least), and `EVERCHAT_GATEWAY_URL` and
  `EVERCHAT_GATEWAY_KEY` (the inference gateway, both needed: a deployment
  has no person's home, so the entry does not read the terminal's file of
  the gateway).
- It prints the server's address on the standard output
  (`http://<host>:<port>`, an IPv6 address in brackets), and the reason of
  a failed start (code 1) or its diagnostics on the standard error. A
  failure to listen names the field `listen.host`, the port and the
  platform's code (such as `EADDRINUSE`), never the host or the platform's
  message. A second process on the same schema does not start (the guard).
- Its end: SIGINT or SIGTERM (code 130), or the loss of the guard
  (`Guard.lost` of `@everchat/mariadb/guard`: its connection ended, or a
  check of the lock failed or did not answer). At the loss it prints
  `everchat host: the lock everchat-<schema> is lost (...)` at once, the
  scope closes (`serve`'s end: no request is given to a route from its first
  step; each loaded chat unloaded), and the process exits with code 1; a
  store that does not answer cannot hold it longer than `END_MAX` (10 s).

## Its check

The scoped check of the package (the root `AGENTS.md`, "Checks"):
`just scoped packages/host/src/main.test.ts packages/host/src/stack.test.ts
packages/host/tests/hosted.test.ts`, where the cases on a server skip; the
last runs on a server by `just alone packages/host/tests/hosted.test.ts`.
