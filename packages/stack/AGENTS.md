`packages/stack/` (`@everchat/stack`): the stack of a host's chat, which
`everchat serve` of `@everchat/local` and the hosted entry of
`@everchat/host` share. The root `AGENTS.md` holds the rules for every
file, and says why the package is there ("Be modular").

## Files and entries

- `.` (`packages/stack/src/stack.ts`): `hostedStack(options)`, the stack
  of a host's chat as a function of a store (the hosted set of functions,
  the bounds of one program, the cap of one answer, the hub, and `rules`,
  the text of a deployment's instructions at the head's end); the caller
  gives the wire (`wire`) and the program of the sandbox's worker
  (`worker`). `WORKER`, the hosted entry's worker program, next to it.
  With `provider`, a function of a chat's name (its tenant's UUID and its
  own) that the caller gives, each load of a chat asks it for a provider's
  functions (`Provided`: the entries, and the names of those that are not
  there now). The head and the sandbox get them from that one value, after
  the hosted set. This package knows no MCP; the hosted entry's is
  `packages/host/src/provider.ts`, and `everchat serve` gives none.
  `LIMITS`, the host's two limits that are needed before the host is made
  (the hub, the store). Its tests: `src/stack.test.ts`, over SQLite and a
  fake wire (`@everchat/openai/testing`).
- `packages/stack/src/worker.ts`: the program of the sandbox's worker
  thread of the hosted entry (`WORKER`).

## Its imports

Its files import the core, `codemode` and `effect`, and no built-in
module; nothing of `local`, `openai`, `sqlite`, `server`, `mcp`,
`wakeups`, `mariadb` or `host` (`tools/graph.ts`, the row of
`@everchat/stack`). The wire comes from the caller. Its tests import
`@everchat/openai` (its tag, and its fakes of `./testing`) and
`@everchat/sqlite` (its store, and its helpers of `./testing`),
development packages.

The package is the reason why the manifests have no cycle, and why a
change of the store on MariaDB does not reach `local`: `local` and `host`
both import it, and it imports neither of them, nor `mariadb`.

## Its check

The scoped check of the package (the root `AGENTS.md`, "Checks"):
`just scoped packages/stack/src/stack.test.ts`.
