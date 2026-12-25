`packages/host/` (`@everchat/host`): the hosted entry, the host
(`@everchat/server`) on the store on MariaDB (`@everchat/mariadb`), for a
deployment. The stack of a host's chat is `@everchat/stack`'s
(`packages/stack/AGENTS.md`). The root `AGENTS.md` holds the rules for
every file, and says why the package is there ("Be modular").

## Files and entries

- The package has no entry: no other package imports it.
- `packages/host/src/main.ts`: the hosted entry, run by
  `just host <config>` from the source (`bun packages/host/src/main.ts
  <config>`), and as process 1 of the container image; not in the
  executable `everchat`. Its head comment says its
  config, its environment, its start, what it prints, and its end. Its
  tests: `src/main.test.ts` (no server), and `tests/hosted.test.ts`.
- `packages/host/src/provider.ts`: the provider of a deployment: its part of
  the config, and the load of its functions for a chat ("The provider"). Its
  tests, `src/provider.test.ts`, load from a server of `tests/provider.ts`, a
  fake provider over HTTP on 127.0.0.1, with the TestClock for each limit.
- `tools/providerexample.ts`, outside the package: the example of a provider,
  for a person to copy (`docs/deploy.md`, section 9). It is not in the container
  image. `hosted.test.ts` starts it, by its path.
- `packages/host/tests/held.ts`: the entry (its `run`) with its start held
  in the bind, and again after the take of the lease, each until its
  standard input gives a line or ends, and with no interruption of that
  wait (as a lookup of a host's name), for the cases of a signal and of the
  lease lost in the start; it says on the standard error when each is held
  and when the bound on the end starts (`Seams` of `main.ts`).
- `packages/host/tests/rotated.ts`: the entry (its `run`) with a login from
  a secret, over a client of the tests in the place of the SDK's of AWS
  (`Seams.credentials`): the secret is a file, and each read is counted.
- `packages/host/tests/quick.ts`: the entry (its `run`) with short pauses of
  a chat's load again (`Seams.again`).
- `Dockerfile` and `.dockerignore`, at the root: the container image ("The
  container image"). `docs/deploy.md`: the guide for the administrator of a
  deployment; `src/main.test.ts` reads its example of the config and its
  order of the tables, and runs its step for the user's password with an
  `openssl` and a client of its own; it also compares the guide's limits of a
  provider with the code's.
- `packages/host/tests/certs.ts`: a certificate authority and its server
  certificates for the cases over TLS, made in the process, so that no key
  is in the repository and no `openssl` is needed.
- `packages/host/tests/hosted.test.ts`: the hosted entry end to end, as a
  process, on a private MariaDB server that listens on its socket, and on a
  port of 127.0.0.1 with TLS: a keyed send, a restart and the
  replay with two tenants, each event's text its own tenant's; two
  processes on one schema (the second waits for the lease, says so once,
  and gives no request to a route; after a SIGKILL of the first it takes the lease and
  closes the dead launch as a crash); a host paused (SIGSTOP) past its
  lease with a turn in flight (a second takes it at epoch 2, goes on with
  the turn at its start and writes; the first resumes, writes nothing more,
  its unload included, and exits with code 1); a turn in flight at a
  SIGTERM and at a SIGKILL (the second gives its one reply with no send); a take that waits for a write in flight (root holds the
  chat's row inside the write, after the fence); the writes of two chats
  at the same time; the hand-over at SIGTERM (the second serves within
  2 s of the signal, both launches end as `exit`, the lease released); a
  drain at SIGTERM that waits on the store (root holds the chat's row: at
  the bound, the lease's time, the first ends its statement on the
  server, releases the lease and exits with code 1, and the second takes
  the lease within 2 s while root still holds the row; the first's health
  is 503 from the signal on); a SIGTERM in the
  bind (`tests/held.ts`: the bound starts at the signal, while the bind
  is held; then code 130, and the lease never taken); a host stopped
  inside a write (SIGSTOP after its fence: the server ends its idle
  transaction, the second takes the lease while the first is stopped, and
  the first's message is not in the log); the lease lost
  (root gives it to another owner: the first says so and exits with code
  1, a send after that line is refused and writes nothing, a second
  takes it); the lease lost in the start, after the bind and the take
  (`tests/held.ts`); the health of a host that waits (200, and 503 with
  `retry-after` for all else), that serves, and that ends; a wrong stage or
  schema where the port is taken (its own line, so the host never came to
  its bind); the instructions in the requests that the vendor gets, changed
  over a restart, and none; a provider that two tenants' chats call, with
  each call's tenant and chat, a refusal's reason, a function that the config
  does not name, and the line of one that is not there; a provider that is down
  at the start, and one whose calls alone fail (the health, the replies, and no
  request more to the model); the example provider (`tools/providerexample.ts`)
  as a process, with two tenants: a search, a read of what it found, the answer;
  a read that the config does not name; its end and its start again under a host
  that serves, with the guide's statement of the calls that failed; a provider
  with a certificate of a private authority, with and without
  `NODE_EXTRA_CA_CERTS`; a call of a provider in flight at a SIGTERM and at a SIGKILL (the
  provider hears its end, and the next host does not send it again); the database away while the host serves (503
  busy on each route, the health 200, then the host goes on); the password
  of the store's user changed while the host serves, its connections ended
  and a turn in flight (`tests/rotated.ts`: 503 busy until the secret has
  the new one, then all goes on under the same lease, each message once,
  and neither password in a line of the host or a row); a turn over TCP
  with TLS, the config from the variable and the user made with `require
  ssl`; the server restarted under a host that serves, with two turns in
  flight (503 busy while it is down, then the same sends pass with their
  keys, under the same lease, each message and event once); the table of the
  token use held by root while a compaction's result is written
  (`tests/quick.ts`: 5 paid compactions in a row, then the long pause; with
  a table that nobody else can read, the loads fail and pay nothing; then
  the message that waits gets its one reply with no new send); each fault of
  a store that a host cannot use at its start, over TCP with TLS and by a
  socket, by its line; another stage in
  the database than the config's, or none (code 1 and one line, the lease
  not taken; after the administrator's update the host serves); a backend with
  the secret and HTTP only (it makes the chats of two new tenants while the
  host serves, repeats a request, and reads the token use of a turn, before
  and after a restart); a chat, and
  a tenant, deleted by the administrator while the host has the chat loaded,
  with a turn in flight and a socket open (`no_chat` and `404`, no row comes
  back, the other chats go on); a port that is
  taken (the lease never taken). The orders come from signals and from rows
  that root holds, not from timers; the fake vendor holds one answer
  until the case lets it go. A turn's end is awaited by R5's `wait`, with
  no fixed sleep. It
  is a file of the MariaDB tier (`mariadb_more` of the `justfile`), and it
  skips with no `EVERCHAT_MARIADB`. `just alone
  packages/host/tests/hosted.test.ts` runs it on the servers of the depth;
  `just land` runs it so when `packages/host` is reached.

## Its imports

It may import the core, `server`, `mariadb`, `aws`, `openai`, `stack`,
`mcp` (loaded only when the config has a provider), `effect` and `@effect/platform-bun`; not `local` and not `wakeups`
(`tools/graph.ts`, the row of `@everchat/host`). Of the built-in modules
its sources take `node:net` (the check of an IP address) and `node:os` (the
host's name of a launch). Its tests import no other package of the
workspace as a development package; the fake provider is made with
`@modelcontextprotocol/server`, one of its `devDependencies`. No package imports `host`, so a change
of it reaches only its own tests; and `local` reaches neither `host` nor
`packages/mariadb/` (local's row of `tools/graph.ts`).

## The hosted entry

- Its config comes from one of two places (`readConfig`): the file whose
  path is its one argument, or, with no argument, the variable
  `EVERCHAT_HOST_CONFIG`, deleted once read. Both, or neither, ends the
  start with code 1 and one line.
- Its config (JSON, `Schema`, no field more): `store` (the config of
  `@everchat/mariadb/config`, with the required `stage`, the name that the
  database must have: `packages/mariadb/AGENTS.md`, "The stage"), `listen`
  (`host`, `port`), `origins`, and three optional ones, `login`,
  `instructions` and `provider` ("The provider").
  `listen.host` is a host's name (labels of letters, digits and `-`, as
  DNS has them) or an IP address, IPv6 with no zone, and nothing else:
  no user, no password, no port, no scheme, no path. A fault names the
  field, never the value; a name that is not plain is quoted, escaped and
  cut (`fieldPath` of `@everchat/mariadb/config`).
- `login` says where the store's user and password come from. With none,
  they come from the environment (below). `{ "aws": { "secret": "<name or
  ARN>", "region": "<region>" } }`, `region` optional, takes them from AWS
  Secrets Manager (`packages/aws/AGENTS.md`: the secret's form, and who may
  read it). Only then does the process load the SDK of AWS. The password of
  a secret may change while the host serves: the store reads the secret
  again when the server refuses the login (`packages/mariadb/AGENTS.md`, "A
  password that changes"). A new password in the environment takes a
  restart.
- `instructions` is a text of the deployment's own instructions for all
  its chats, at most 32,768 bytes of UTF-8 (`RULES_MAX` of
  `@everchat/core/head`). It takes the way of the local program's `rules`
  (`hostedStack`'s `rules`, then `head`), so it stands at the end of the
  system prompt of each turn and each compaction, under the title "# The
  user's instructions" (`packages/core/AGENTS.md`). With none, or a blank
  one, the head is as with no field. The config is read once: a change
  takes a restart, and holds from each chat's next load.
- Its start, in this order: the config, the environment, the schema's
  files, the store's checks (the schema, the stage), the bind, the lease,
  the stack, the routes. So a host with a wrong config, schema or stage
  never listens, and a host that waits for the lease does.
- Its health, for a load balancer's check: `GET /health`, with no token
  (`docs/host.md`, "R13: the health"). `200` and `{"status":"waiting"}`
  from the bind until it serves, `200` and `serving` then, `503` and
  `ending` from a SIGINT or SIGTERM or the loss of the lease to the
  process's end. A host that waits, or ends, answers every other request
  with `503 busy` and `retry-after: 1`. `waiting` is `200` so that a
  rolling deploy, which stops the old process once the new one is healthy,
  comes to its end. The health does not ask the database: a host whose
  database is away for a moment answers its requests with `503 busy`
  (`docs/host.md`, "An error"), and no check should stop it for that.
- Its environment, each variable deleted once read: `EVERCHAT_HOST_CONFIG`
  (above),
  `EVERCHAT_MARIADB_USER`, `EVERCHAT_MARIADB_PASSWORD` (the store's
  `Credentials`; with a `login` in the config they are not needed, and not
  used), `EVERCHAT_HOST_SECRET` (the
  secret of tokens, hex, 32 bytes at least), `EVERCHAT_PROVIDER_KEY` (the
  provider's key, 32 characters at least; needed with a `provider` in the
  config, and not used with none), and `EVERCHAT_GATEWAY_URL` and
  `EVERCHAT_GATEWAY_KEY` (the inference gateway, both needed: a deployment
  has no person's home, so the entry does not read the terminal's file of
  the gateway).
- It prints the server's address on the standard output
  (`http://<host>:<port>`, an IPv6 address in brackets), and the reason of
  a failed start (code 1) or its diagnostics on the standard error. A
  failure to listen names the field `listen.host`, the port and the
  platform's code (such as `EADDRINUSE`), never the host or the platform's
  message. A store that it cannot use at the start gives the line of
  `connectFault` (`packages/mariadb/AGENTS.md`, `./client`): what is wrong
  and the error's code, never the driver's text, the user or the address.
  A second process on the same schema waits for the lease
  (`@everchat/mariadb/lease`): it prints `everchat host: another process
  holds the lease: this one waits for it, and answers only GET /health
  before` once; its address it prints when it serves.
- It listens before it holds the lease, so two processes of one machine
  with the same `listen` do not hand over: the second ends at once with
  `EADDRINUSE`. A rolling deploy gives each its own address or port.
- Its end: SIGINT or SIGTERM (code 130): the scope closes, `serve`'s end
  unloads each chat while the lease is still renewed, then the lease is
  released (`until` the database's now), so a process that waits takes it
  at its next try; then the server closes, which answers `503` until
  then. That is the hand-over of a rolling deploy. The drain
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
  the start (the stack, `serve`): a loss before the address is
  printed gives the same line, no address, the bound at once, and code 1.

- A turn whose read or write fails because the database is away, or because
  another transaction holds a lock too long, stops the turn loop of its
  chat. The host unloads the chat and loads it again by itself once the
  database answers, so the turn goes on with no new message. The requests
  to the model that this loses are bounded (`docs/host.md`, section 2, "A
  loop that stopped").
- A turn that the end of the last process cut (a deploy, a crash) goes on
  at the start of the next one, once it holds the lease (section 2, "The
  turns that the last process left").

## The provider

`provider` of the config, `{ name, url, functions }`, gives the chats the
functions of a service that the deployment runs, over MCP
(`src/provider.ts`, whose head comment says each rule; the client is
`packages/mcp/AGENTS.md`'s). With none, a chat has the built-in functions
alone, and no module of the client is loaded.

- **What a chat may use, the config alone says.** `functions` names the
  tools; every other one is refused, never shown to the model, and costs no
  line. The marks of a provider's definitions add nothing.
- A name that the sandbox or a built-in function has is refused at the start,
  as a fault of the config (the core's `refusals` over `HOSTED` and the
  config's names); the load checks the names again.
- `url` is `https:`, or `http:` for `localhost`, 127.0.0.0/8 and `::1`. The key
  goes as the bearer token, from the environment. It has 32 characters
  at least, and it is taken out of what the provider answers, or the answer is
  refused (`packages/mcp/AGENTS.md`, "The secrets"); a key in the address would
  not be.
- **One list for all chats**, asked for with no name of a chat, with
  `HOSTED_LIMITS` and `HOSTED_ANSWERS`: 5 s for a load, 30 s for a call, 1 MiB
  for an answer. So the head is the same in all chats while the definitions stay
  the same, in whatever order they come.
- **The kept list.** The process keeps the last list that worked, with its
  connection, in memory only (the root `AGENTS.md`, "All state in the chat's
  database", says why). A list younger than `FRESH` (60 s) is taken as it is;
  else one load at a time asks, for all chats, in a fiber of the process, so a
  chat that stops waiting ends nothing. After a load that failed none begins for
  `RETRY` (30 s), and the chats get the kept list; with none, the built-in
  functions alone. Nothing is asked before the first chat loads. A list's
  connection closes when a newer list is there and its last chat is unloaded,
  and nobody waits for that close.
- **The calls at one time** (`CALLS`): 4 of a chat, 16 of a tenant, 64 of the
  process. Past a cap a call waits its turn, inside its 30 s; one that got no
  turn was not sent, and its error says so. `docs/host.md`, section 8, "The
  provider's numbers", says why these numbers.
- **No fault of the provider is a fault of the host**: the load gives no error,
  so no chat's load fails for it, and a call's fault is an error in the program.
- **Who calls.** Each call has the tenant's and the chat's UUID in its
  `_meta` (`io.everchat/tenant`, `io.everchat/chat`), which the program cannot
  set. They are no proof of a person, and whoever holds the key can call for
  any chat. So this is enough only for functions whose answers are the same
  for everyone; one that reads or changes a person's own things waits for a
  proof of the person, which does not exist yet.
- A refusal of the provider (a result with `isError`) is an error of the
  function, with the provider's reason, which the program can catch.
- **Left out**, each with one line on the standard error (the source
  `provider`): what the client refuses; a function that needs an approval,
  since no route can answer one; a name of the config that the provider does
  not have. A line comes again only after a list without its cause. A load that
  failed has one line until one works, and a list that changed has one, with
  what is new, changed and gone.
- Each name of the config that a chat did not get is an absent function
  (`packages/core/AGENTS.md`): a turn that began with it, before a crash,
  gets an error that names it, and goes on. A name that the config itself
  lost gets the engine's own error.

## The container image

`just container-image [tag]` builds it from the root's `Dockerfile`, with
`docker`, on this machine; no recipe pushes it, and no tier builds it.

- `.dockerignore` refuses all, and then names what gets in: the manifests of
  the workspace and `bun.lock` (the frozen install needs each manifest), the
  sources of this package and of those that it depends on, less their
  tests, the schema's files, and the licence. A new dependency of `host` on a
  package of the workspace needs its line there. `tools/containerimage.test.ts`
  compares the files that get in with the ones that the entry needs, so it
  fails until then; it also holds the pins and the user of the `Dockerfile`.
- The base is `oven/bun`, by its version and its digest, the version that the
  tests run on. Change the two together.
- `bun install --frozen-lockfile --production --filter @everchat/host`: the
  packages of the entry alone.
- The entry is process 1, as the user 1000, which owns no file there. It
  writes no file, so it runs with a read-only file system.

## Its check

The scoped check of the package (the root `AGENTS.md`, "Checks"):
`just scoped packages/host/src/main.test.ts
packages/host/tests/hosted.test.ts`, where the cases on a server skip; the
last runs on a server by `just alone packages/host/tests/hosted.test.ts`.
