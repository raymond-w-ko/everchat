`packages/host/` (`@everchat/host`): the hosted entry, the host
(`@everchat/server`) on the store on MariaDB (`@everchat/mariadb`), for a
deployment. The stack of a host's chat is `@everchat/stack`'s
(`packages/stack/AGENTS.md`). The root `AGENTS.md` holds the rules for
every file, and says why the package is there ("Be modular").

## Files and entries

- The package has no entry: no other package imports it.
- `packages/host/src/main.ts`: the hosted entry, run by
  `just host <config>` from the source (`bun packages/host/src/main.ts
  <config>`); not in the executable `everchat`. Its head comment says its
  config, its environment, its start, what it prints, and its end. Its
  tests: `src/main.test.ts` (no server), and `tests/hosted.test.ts`.
- `packages/host/tests/held.ts`: the entry (its `run`) with its bind held
  until its standard input gives a line or ends, and with no interruption
  of that wait (as a lookup of a host's name), for the case of the lease
  lost in the bind; it says on the standard error when the bind is held
  and when the bound on the end starts (`Seams` of `main.ts`).
- `packages/host/tests/hosted.test.ts`: the hosted entry end to end, as a
  process, on a private MariaDB server: a keyed send, a restart and the
  replay with two tenants, each event's text its own tenant's; two
  processes on one schema (the second waits for the lease, says so once,
  and serves nothing; after a SIGKILL of the first it takes the lease and
  closes the dead launch as a crash); a host paused (SIGSTOP) past its
  lease with a turn in flight (a second takes it at epoch 2 and writes;
  the first resumes, writes nothing more, its unload included, and exits
  with code 1); a take that waits for a write in flight (root holds the
  chat's row inside the write, after the fence); the writes of two chats
  at the same time; the hand-over at SIGTERM (the second serves within
  2 s of the signal, both launches end as `exit`, the lease released); a
  drain at SIGTERM that waits on the store (root holds the chat's row: at
  the bound, the lease's time, the first ends its statement on the
  server, releases the lease and exits with code 1, and the second takes
  the lease within 2 s while root still holds the row); a SIGTERM in the
  bind (`tests/held.ts`: the bound starts at the signal, while the bind
  is held; then code 130 and the lease released); a host stopped
  inside a write (SIGSTOP after its fence: the server ends its idle
  transaction, the second takes the lease while the first is stopped, and
  the first's message is not in the log); the lease lost
  (root gives it to another owner: the first says so and exits with code
  1, a send after that line is refused and writes nothing, a second
  takes it); the lease lost in the bind (`tests/held.ts`); another stage in
  the database than the config's, or none (code 1 and one line, the lease
  not taken; after the administrator's update the host serves); a backend with
  the secret and HTTP only (it makes the chats of two new tenants while the
  host serves, repeats a request, and reads the token use of a turn, before
  and after a restart); a chat, and
  a tenant, deleted by the administrator while the host has the chat loaded,
  with a turn in flight and a socket open (`no_chat` and `404`, no row comes
  back, the other chats go on); a port that is
  taken (the lease released). The orders come from signals and from rows
  that root holds, not from timers; the fake vendor holds one answer
  until the case lets it go. A turn's end is awaited by R5's `wait`, with
  no fixed sleep. It
  is a file of the MariaDB tier (`mariadb_more` of the `justfile`), and it
  skips with no `EVERCHAT_MARIADB`. `just alone
  packages/host/tests/hosted.test.ts` runs it on the servers of the depth;
  `just land` runs it so when `packages/host` is reached.

## Its imports

It may import the core, `server`, `mariadb`, `openai`, `stack`, `effect`
and `@effect/platform-bun`; not `local` and not `wakeups`
(`tools/graph.ts`, the row of `@everchat/host`). Of the built-in modules
its files take `node:net` (the check of an IP address) and `node:os` (the
host's name of a launch). Its tests import no other package of the
workspace as a development package. No package imports `host`, so a change
of it reaches only its own tests; and `local` reaches neither `host` nor
`packages/mariadb/` (local's row of `tools/graph.ts`).

## The hosted entry

- Its config file (JSON, `Schema`, no field more): `store` (the config of
  `@everchat/mariadb/config`, with the required `stage`, the name that the
  database must have: `packages/mariadb/AGENTS.md`, "The stage"), `listen` (`host`, `port`) and `origins`.
  `listen.host` is a host's name (labels of letters, digits and `-`, as
  DNS has them) or an IP address, IPv6 with no zone, and nothing else:
  no user, no password, no port, no scheme, no path. A fault names the
  field, never the value; a name that is not plain is quoted, escaped and
  cut (`fieldPath` of `@everchat/mariadb/config`).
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
  message. A second process on the same schema waits for the lease
  (`@everchat/mariadb/lease`): it prints `everchat host: another process
  holds the lease: this one waits for it, and serves nothing before` once,
  and does not listen before it holds the lease.
- Its end: SIGINT or SIGTERM (code 130): the scope closes, `serve`'s end
  unloads each chat while the lease is still renewed, then the lease is
  released (`until` the database's now), so a process that waits takes it
  at its next try. That is the hand-over of a rolling deploy. The drain
  may wait on the store (a chat's row that another holds), so it has a
  bound, the lease's time from the signal, armed in the signal's handler
  (also while the bind, which cannot be interrupted, holds the start). At
  the bound the lease is abandoned (`Lease.abandon`: the fence refuses,
  the store's statements in flight are ended on the server with their
  locks, the lease is released), and the process exits with code 1, at
  most `LAST_MAX` (2 s) later. The bound at a loss (`END_MAX`) does the
  same. Or the loss of the lease (`Lease.lost`: a
  renew found it taken or ended, no renew passed before its end, or a
  write's fence found it not this process's). At the loss it prints
  `everchat host: the lease of epoch <n> is lost (...): this process may
  no longer write, and stops` at once, the scope closes (`serve`'s end: no
  request is given to a route from its first step; each loaded chat
  unloaded), and the process exits with code 1; a store that does not
  answer cannot hold it longer than `END_MAX` (10 s). From the loss on,
  the fence refuses each write, the unload's too, with no statement. The
  watch of the loss starts when the lease is taken, and races the rest of
  the start (the bind, the stack, `serve`): a loss before the address is
  printed gives the same line, no address, the bound at once, and code 1.

## Its check

The scoped check of the package (the root `AGENTS.md`, "Checks"):
`just scoped packages/host/src/main.test.ts
packages/host/tests/hosted.test.ts`, where the cases on a server skip; the
last runs on a server by `just alone packages/host/tests/hosted.test.ts`.
