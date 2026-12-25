# AGENTS.md

## What this project is

EverChat is a hard fork of UniiChat.

- Upstream: https://github.com/VictorTaelin/uniichat
- Our fork: https://github.com/raymond-w-ko/everchat

EverChat is an LLM agent harness. Its core idea: the chat itself is the memory.
A chat never ends. A cheap model compresses the log into a tree
of summaries, and the agent zooms into that tree when it needs detail.

This codebase is yours: what it's for and how it's built are your call, and
you'll keep building on it.

## Words

[GLOSSARY.md](GLOSSARY.md) is the dictionary of this project. Read it first.

## Tools

- [Bun](https://bun.sh) stays the runtime, package manager, test runner, and
  bundler of the project. Do not use npm, yarn, pnpm, or Deno.
- [just](https://github.com/casey/just) is the command runner. Put common
  tasks in the `justfile` as recipes.
- [Effect](https://effect.website) (the `effect` package, version 4.1.2) is
  the library we write the program with. It stays at 4.1.2: the Cloudflare
  build needs no upgrade [Q38]. See "Use Effect as much as possible"
  below.
- TypeScript (`tsc`) checks the types. Bun runs the code without a check, so
  `just check` is a separate step; the `justfile` names its programs. The
  tools' program leaves out `tools/golden.ts`, which imports the old code in
  `ref/`.

## Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.

## Layout

The new code is a Bun workspace (`"workspaces"` in the root `package.json`)
with twelve packages, each in `packages/<name>/` with its own `package.json`.
A package's entries are the keys of its `exports` (see "Be modular").
Each package's own matter, its entries too, is in its `AGENTS.md`:

- `packages/core/AGENTS.md`: `@everchat/core`, the core.
- `packages/openai/AGENTS.md`: `@everchat/openai`, the wire for OpenAI.
- `packages/sqlite/AGENTS.md`: `@everchat/sqlite`, the store on SQLite.
- `packages/mariadb/AGENTS.md`: `@everchat/mariadb`, the store on MariaDB.
- `packages/codemode/AGENTS.md`: `@everchat/codemode`, the engines of the sandbox.
- `packages/local/AGENTS.md`: `@everchat/local`, the rest, the local build.
- `packages/server/AGENTS.md`: `@everchat/server`, the host of many chats over HTTP and WebSocket.
- `packages/mcp/AGENTS.md`: `@everchat/mcp`, the client of functions from outside (MCP).
- `packages/wakeups/AGENTS.md`: `@everchat/wakeups`, the wake-ups by time: reminders and routines.
- `packages/host/AGENTS.md`: `@everchat/host`, the hosted entry: the host on the store on MariaDB.
- `packages/stack/AGENTS.md`: `@everchat/stack`, the stack of a host's chat, which `local` and `host` share.
- `packages/aws/AGENTS.md`: `@everchat/aws`, the store's login from AWS Secrets Manager.
- `packages/<name>/src/x.test.ts`: the tests of one module sit next to it
  (`x.ts`), in its package. A test goes with the code that it tests.

Today twelve of them exist: `@everchat/core`, `@everchat/openai`,
`@everchat/sqlite`, `@everchat/mariadb`, `@everchat/codemode`,
`@everchat/local`, `@everchat/server`, `@everchat/mcp`,
`@everchat/wakeups`, `@everchat/host`, `@everchat/stack` and
`@everchat/aws` ("Be modular" has all thirteen).
Each of the three cut out of `local` holds less than its row says:
`openai` has the wire for OpenAI and none for Anthropic, `sqlite` an
entry for Bun only (`./bun`), and `codemode` two engines, `./thread`
(the engine in a worker thread) and `./inline` (the engine in the
caller's own thread), but none in a separate Worker. `server` is the host
alone: the lease is in `mariadb`, and the provider in `host`. `mcp` has the
client (`.`: the load of a server's functions, their checks, a call) and its
connection over HTTP (`./http`), which `local` uses for its connectors and
`host` for its provider. `wakeups` has all of the wake-ups for the local use:
the times (`./time`), the source of their messages (`./source`), the firer
(`./firer`), the model's functions (`./functions`) and the person's command
(`./commands`); a hosted chat has none. `mariadb` has the store on MariaDB (`./store`:
`checkedStore`, which runs the start's check of the schema, `./check`, and
the check of the stage's name, and then gives the take of the lease of the
deployment, `./lease`, whose fence is the first statement of each write,
and with it `Chats`), its config and credentials' interface
(`./config`), and the driver's client over a socket or TCP with verified
TLS (`./client`), whose login may change while the host runs; `aws` has
the login from AWS Secrets Manager; the store's user's rights are
`schema/mariadb-admin/grants.sql`, and the hosted entry that serves it is
`packages/host/src/main.ts` (`just host <config>`). `host` holds that
entry and the load of its provider's functions (`src/provider.ts`), and
`stack` the stack of a host's chat, which the entry and `everchat serve` of
`local` share.
`cloudflare` does not exist yet.

Run the full check (see "Checks") before you say that a change is done.

After a change to the sandbox, the build, or the dependencies, run
`just test-build`: `just test` runs from source, and does not show a
fault that only the executable has.

File names are lowercase. Multi-word names are written as one word
(`askai.ts`, `openai.ts`).

The rest:

- `docs/`: the design documents, and `docs/deploy.md`, the guide for the
  administrator of a hosted deployment.
- `Dockerfile`, `.dockerignore`: the container image of the hosted entry
  (`just container-image`; `packages/host/AGENTS.md`, "The container image").
- `schema/mariadb/`: the schema of the store on MariaDB as `.sql` files, one
  for each table, in `skeema`'s layout, which an administrator applies; no
  code. The recipe `just schema` writes the tables' files (and the SQLite
  block of `docs/schema.html`) from the one description of the tables,
  `@everchat/core/tables`; do not edit them by hand. `just check` fails
  when one differs from the description, as with a lock file. `schema/mariadb-admin/`: the administrator's statements of rows and
  rights beside it (the seed of `everchat_kind` and of the lease's row with
  the stage's name, the grants to the user `everchat`, and the deletion of a
  chat or a tenant). No `.sql` file is under
  `packages/` (`packages/mariadb/AGENTS.md`, "The schema's files").
- `docs/notes.md`: facts about the tools that cost time to find. Read it
  before you work on the store, the inspector, or their tests.
- `tools/`: scripts outside the packages, which import them by their names
  (the root `package.json` names all twelve); `just check` checks the types of
  all but `golden.ts` (`tools/tsconfig.json`). `tools/graph.ts` is a step of
  `just check` (see "Be modular"), and `tools/graph.test.ts` its tests.
  `tools/schema.ts` is the recipe `just schema`, and with `--check` a step
  of `just check`; `tools/schema.test.ts` is its tests.
  `tools/containerimage.test.ts` checks, with no Docker, what gets into the
  container image. `tools/mcpexample.ts` is an example of a connector for the
  local use (`just mcp-example`), and `tools/providerexample.ts` one of a
  provider for hosted chats (`just provider-example`; its tests,
  `tools/providerexample.test.ts`, and `packages/host/tests/hosted.test.ts`).
  `tools/golden.ts` makes `packages/local/tests/golden.json` from the old
  code. `tools/probe.ts` sends real requests to a vendor (see "Model access
  through the author's inference gateway"). `tools/sample.ts` makes a chat
  with no model, to look at in the inspector (`just sample <home>`).
  `tools/scratch.sh` makes the scratch of a test run, which `just test`,
  `just test-build`, `just test-mariadb` and `just alone` source, and
  `tools/scratch.test.ts` is its tests.
- `ref/`: the old code, for reading only, outside the packages. See
  `docs/history.md`, "A rewrite, in place". It has the old layout inside (`ref/src/`,
  `ref/tests/`), and also the old site (`ref/web/`), the old iOS app
  (`ref/ios/`, which follows Swift naming), and the old `README.md`,
  `ISSUES.md`, and `justfile`.
- The old code is in `ref/`. The git tag `before-rewrite` marks the last
  commit before the move. `ref/` is for reading only: do not edit it, and do
  not import from it. Keep it out of the build, the type check, and the tests
  (`bunfig.toml` keeps it out of `just test`). When the new code no longer
  needs it, we delete `ref/` in one commit.
- The old code still runs from inside `ref/`. `cd ref && just test` runs its
  tests. Use this to compare the port with the old behavior.
- The documents in `docs/` that describe the old code cite its files without
  `ref/` (for example `src/memory.ts`). Read such a path as a path in `ref/`.
  The line numbers stay exact, because `ref/` does not change.

## Checks

- Full check: `just full`, about 75 s (ec-13, at a load of about 1: 74 s;
  ec-7: 55.5 s at a load of about 3, at most 3.71 GB for the three tiers
  together). It is the
  landing's depth, `full`: the MariaDB tier runs on 10.11 only, with the
  files whose cases differ by version on 11.8 too, and the seeded tests
  run 20 seeds. `just check` takes about 7 s; then the three tiers run
  side by side: 2,519 tests in 43 s on 12 workers, 65 tests on the
  executable in 17 s, and 556 tests on MariaDB in 65 s, the longest (522 on
  10.11 in 60 s, then 34 on 11.8 in 5 s; alone, the first take 50 s:
  99 s of files, two at a time, 38 s of them the hosted entry's). Before ec-7, with both versions
  and 100 seeds, the run took about 120 s, and before ec-3, with each
  tier's files one after another, 483 s.
  `just workers=<n> full` sets the count of workers of the unit and build
  tiers; the MariaDB tier keeps its 2 files at one time by design (each
  file starts its own servers).
- Deep check: `just deep`, the full check at the depth `deep`: the MariaDB
  tier runs every file on 10.11 and on 11.8, and the seeded comparison
  of the two stores (`packages/mariadb/src/compare.test.ts`) runs 100
  seeds (the comparison of the rules of a wake-up with its model,
  `packages/core/src/wake.test.ts`, runs in memory, with its own count). About 135 s
  (ec-7, two runs: 134.6 s and 132.7 s, at most 3.64 GB): the MariaDB
  tier is the longest, 897 tests in 126 s. Run it each week, and before a
  release; the lead schedules it. It is not the landing's check: a change
  lands on `just full`. `just seeds=<n> full` (or `deep`) runs another
  count of seeds; the depth is the variable `depth` of the `justfile`
  (`EVERCHAT_DEPTH` for the tests), and the count `EVERCHAT_SEEDS`.
- To stop a run of tests: a SIGINT to its process group (Ctrl+C), or a
  SIGTERM to `just`. A SIGINT to the pid of `just` alone does not stop it:
  `just` passes on SIGTERM only, by its design (the `justfile`'s head).
- Full check of one file: `just alone`, with the file's path from the root
  as its one argument (`just alone packages/server/src/reads.test.ts`). It
  runs the tests of that file as `just full` runs them, with no check of
  the types: a file of `packages/mariadb` on the MariaDB servers of the
  depth, and a file of `just test-build` from the source and then on the
  executable. A file that failed in the full check runs alone by it, and
  one that failed in the deep check by `just depth=deep alone <file>`.
- MariaDB check: `just test-mariadb`, every test of `packages/mariadb` (the
  helper `packages/mariadb/tests/server.ts`, the driver's client, and the
  schema's files of `schema/mariadb/`, made on each server), and the hosted
  entry end to end (`packages/host/tests/hosted.test.ts`, `mariadb_more` in
  the `justfile`), on private
  MariaDB servers, each on a socket in the test's temporary directory,
  with no TCP port: at the depth `full` on 10.11, and the files whose
  cases differ by version (`mariadb_both` in the `justfile`) on 11.8 too;
  at the depth `deep` every file on 10.11 and 11.8. It needs `nix` (on
  x86_64-linux), which fetches the two pinned servers from the binary
  cache; with no `nix` it fails. `just full` ends with it.
- Scoped check: `just scoped <test files>`, for the files of one change,
  with their paths from the root (for example
  `just scoped packages/core/src/memory.test.ts` or
  `just scoped packages/sqlite/src/store.test.ts`). It runs `just check`
  first.
- Landing check: `just land main` (or `just land --base <commit>`), for a
  change on a branch, before you ask for its landing. It finds the paths
  that changed since the base (and the work tree's own), and runs
  `just check` and only the tiers that they can break: the test files of
  each changed package and of the packages that import it (their tests
  too), with the tests of `tools/` that import one of them, `test-build`
  when `packages/local` is among them, the MariaDB tier for a change of
  `mariadb`, `sqlite`, the core's store or `schema/`, and else, when
  `packages/host` is among them (a change of the hosted entry, its stack,
  the server, or another package that it imports), the hosted entry's file
  end to end alone (`just alone packages/host/tests/hosted.test.ts`). A change of
  docs only runs `just check` (and the tests that read the page, for
  `docs/schema.html` and `docs/deploy.md`); a change of what every tier depends on (the
  root's manifests, `bun.lock`, `bunfig.toml`, `tsconfig*.json`, the
  `justfile`, `tools/`, the `Dockerfile`) runs `just full`, and so does a symlink anywhere in
  the tree (a tracked one, or an untracked one in the change): the script
  does not follow links. Its first line says the scope and why. The rules
  are in the head of `tools/land.ts`. It does not replace
  the full check above.
- One case again, or one file, in a fresh process (a loop of runs, a
  mutant): `bun test --isolate --timeout 20000 <path from the root> -t
  <name>`, started at the root of the tree or of its copy, never in a
  package's directory. Bun reads `bunfig.toml`, and so the preload
  `tools/tmproot.ts` that removes the run's temporary files, only in the
  directory where `bun test` starts.
- Full check in a worktree: yes
- Worktree setup: `bun install --frozen-lockfile`
- Message check: `bun tools/words.ts --message`

## Read before you work on

- a design change: `docs/design.md`, `docs/references/optchat.md`, `docs/history.md`.
- a part that the factory touches: `docs/factory.md`.
- the hosted entry's config, environment, health or start: `docs/deploy.md`,
  which tells an administrator about each.
- the store or the inspector: `docs/notes.md`.
- the schema: `docs/schema.html`.
- a fault of `tools/graph.ts`: its header, and `docs/boundaries.md` for its accepted risks.
- a package: its `AGENTS.md`.

## Where we are going

Our goal is to make EverChat "battle hardened" and fit our own needs:

- Correct under failure: crashes, partial writes, network errors, bad model
  output.
- Tested: each fix comes with a test that fails without the fix.
- Clear: code and docs that a new reader can follow.
- Shaped to our use, even when that means we diverge from upstream.

This is the high-level goal. `docs/design.md` holds its settled design. Each
step toward it still needs its own design, inside that one.

A real run needs the owner's yes first. Do not start a run of EverChat with
a real model (a chat, in either interface, that sends requests to a real
model), and do not deploy to the owner's Cloudflare account, until the
owner has said yes. In the factory, that yes is an approval card [Q53]
(`docs/design.md`, "The goal and the order"). A run with a fake vendor, as
in the tests, needs no yes. A probe (`tools/probe.ts`) is not such a run:
it keeps its own rule, the list of probes by vendor in the section on
model access, below.

To run the program by hand against no real model, start a fake vendor, give
its address as `EVERCHAT_GATEWAY_URL`, and name a new home with
`EVERCHAT_HOME`, as these tests do. `just run` with neither sends real
requests through the inference gateway and writes the chat in `~/.everchat`,
the person's own chat.

### How EverChat will be used

Keep all the uses in mind: subagents must be cheap and solid, and nothing in
the core may need the factory, or one host.

How the factory runs a harness, and what it needs from one: `docs/factory.md`.

### Use other libraries where they fit

Use a library instead of handwritten code where it does the job and does not
take control that the memory needs:

- Code mode is EverChat's own code: the code of `pi-codemode` 1.5.2 (from the
  [pi libraries](https://github.com/earendil-works/pi),
  `@earendil-works/pi-*` on npm; MIT), adopted. The engine's part is in
  `packages/codemode/src/pi`, the core's part in `packages/core/src/codemode`,
  each with its notice `LICENSE.md`. Each change of it is listed in the notice
  and gets one review from each vendor. A correction of upstream is merged by
  hand: the notice says how to see them.
- `pi-tui` for the terminal's screen and keys (see "The terminal and pipe
  mode" in `packages/local/AGENTS.md`).
- `pi-schema` for JSON Schema that comes from outside (a provider's
  definitions): the engine does not check it [Q45].
- For MCP, the official SDK, not `pi-mcp` for now: `pi-mcp` speaks only an
  old version of the protocol [Q45].
- Other pi packages where they fit. Check each one against our needs before
  you adopt it.

### Be modular

Each part must have a clear boundary, so that we can test it alone and replace
it. In particular, the core (the memory and the agent loop) must not depend on
the server, the web, accounts, or billing. In the old code the chat logic
lives in `ref/src/server.ts`, so this is a large change.

The ten packages of the design (`docs/design.md`, "Packages"), and three
more, `@everchat/host`, `@everchat/stack` and `@everchat/aws`, and what each
may import:

| Package | Holds | May import |
| --- | --- | --- |
| `@everchat/core` | the memory, the turn loop, requests, the cache, the head, the tags of the seams | `effect` |
| `@everchat/openai` | the wire for OpenAI; Anthropic's comes next to it | `core` (its requests) |
| `@everchat/sqlite` | the store on SQLite: an entry each for Bun, Node and a Durable Object | `core` |
| `@everchat/mariadb` | the store on MariaDB, the lease and its fence | `core`, `sqlite` (its entry `./sql` only), `@effect/sql-mysql2` |
| `@everchat/codemode` | the engine: in a worker thread, or in a separate Worker | `core`, `quickjs-wasi` |
| `@everchat/mcp` | the client of functions from outside (MCP): the load of a server's definitions, the checks, a call | `core`, `@modelcontextprotocol/client`, `@earendil-works/pi-schema` |
| `@everchat/local` | the terminal, the shell, the files, the inspector, the executable; for now `everchat serve` | `core`, `openai`, `sqlite`, `codemode`, `mcp`, `wakeups`, `server`, `stack` (for `everchat serve`), `@modelcontextprotocol/client` (its stdio entry), `pi-tui`, `@effect/platform-bun`; not `mariadb`, not `host` |
| `@everchat/server` | HTTP and WebSocket, the provider | `core`, `openai`, `mariadb`, `codemode`, `mcp` |
| `@everchat/cloudflare` | the Durable Object of a chat | `core`, `openai`, `sqlite`, `codemode` |
| `@everchat/wakeups` | reminders and routines, optional | `core` |
| `@everchat/host` | the hosted entry (the host on the store on MariaDB, a process of Bun) | `core`, `server`, `mariadb`, `aws`, `openai`, `stack`, `codemode`, `mcp`, `@effect/platform-bun` |
| `@everchat/stack` | the stack of a host's chat, which `local` and `host` share | `core`, `codemode` |
| `@everchat/aws` | the store's login from AWS Secrets Manager, optional | `mariadb` (its entry `./config` only), `@aws-sdk/client-secrets-manager` |

`@everchat/host`, `@everchat/stack` and `@everchat/aws` are not of the
design's first ten. The SDK of AWS stays in `aws`, which only `host` imports:
the store asks for its login through an interface, so a deployment outside
AWS needs nothing of it. The
server's package may hold no store, no wire, no engine and no module of
Bun or of Node (`packages/server/AGENTS.md`, "Its imports"), and the
hosted entry needs all of them; `local` must not hold the store on
MariaDB. So the entry has a small package of its own: it imports the
server and the store, and no package imports it. The stack of a host's
chat, which `everchat serve` of `local` and the hosted entry share, is a
package of its own too, `@everchat/stack`, which imports neither of them
and not `mariadb`. So the manifests have no cycle, and no package that
`local` depends on depends on `mariadb`: a change of the store on MariaDB
does not reach `local` or `just test-build`. The lease is the store's
(`@everchat/mariadb/lease`): its fence runs inside the store's
transactions. When the server's package takes the provider, its rule of
imports is the design's to settle again, and `host` may then go into it.

The rules that keep the boundaries:

- No relative import leaves its package. Import another package by its name
  and an entry of its `exports` (`@everchat/core/memory`). `exports` is the
  package's contract: one entry for each module that another package may
  import, each a `.ts` source. A module that another package needs gets its
  entry; the core has no index that loads all of it.
- A dependency goes in the `package.json` of the package that imports it,
  at an exact version (`"effect": "4.1.2"`); a dependency that only the
  tests use is one of its `devDependencies`. Another package of the
  workspace is `"workspace:*"`. After a change of a manifest, run
  `bun install`, so that `bun.lock` and `node_modules` fit it.
- A package enters `bun.lock` only at a version that the registry has had
  for 14 days or more: `bun install` holds it for each new entry
  (`minimumReleaseAge` of `bunfig.toml`). Where a dependency's range would take a younger
  version, the root `package.json` pins the newest older one in
  `overrides` (today `sql-escaper`: `packages/mariadb/AGENTS.md`, "Its
  imports").
- When `tools/graph.ts` fails, fix the import that its line names: declare the
  dependency, import by the package's name and an entry, or keep the code
  that needs a module out of the core.

### Greenfield: no backward compatibility

- The project is greenfield. No user and no stored chat depends on today's
  code, schema, file formats, commands or interfaces.
- A full refactor or a rewrite of any part is authorized when it gives better
  code. Do not keep an old interface, a shim, a flag or a migration path only
  for compatibility.
- Invest in good code now: a clean, modular design comes before a small change.
- What still holds: the checks must pass, each schema change is designed and
  tested ("All state in the chat's database"), and the factory's harness
  interface must still be met ("How EverChat will be used").

### All state in the chat's database

The rule: the program writes its state to the database. The person writes the
config file by hand, and the program only reads it. Do not keep state in
other files, in other directories, or only in memory, unless you write down
why.

One exception, in memory only: the hosted entry keeps the last list of
functions that its provider gave (`packages/host/src/provider.ts`). It is a
copy of what the provider says, not state of the program: each process asks
for it again, and an old list from a database would give a new process
functions that nobody has checked since. What a restart loses: with the
provider down, the chats have none of its functions until it is back.

The schema (the rest of its rules: `docs/schema.html`; the SQLite file: `packages/sqlite/AGENTS.md`):

- Design the schema before the code that uses it. Each table has a written
  purpose, and each schema change is designed and tested.

### Model access through the author's inference gateway

For now, every request to a model goes through the author's inference gateway, with an
API key, for both vendors. The program reads the inference gateway's address and key
from its environment (`EVERCHAT_GATEWAY_URL`, `EVERCHAT_GATEWAY_KEY`). When
they are not there, it reads `$HOME/.config/ai/proxy.json` (this path on
Windows too). That file has two keys, `base_url` and `api_key`.

The values are secrets. Do not print them, do not log them, and do not put
them in the database. To learn the file's shape, read its key names only.
The same holds for the file `.env` in this repository, which holds the keys
of other services for probes (`OPENROUTER_API_KEY`). Git ignores it. Bun
reads it into the environment of every `bun` command.

The repository is public. In each file, test and commit message, name the
inference gateway only as "the inference gateway" or "the author's inference
gateway". Do not write the name of its program or of its host, and do not
say how it routes requests or signs in. If you are about to write one of
these, write "the inference gateway" instead. A seat can edit the passages
about the gateway. This rule holds for each edit.

A check holds the rule: `just check` fails when a file of the tree holds a
word of the owner's list, in any letter case (`tools/words.ts`). The list is
a file outside the repository, `$HOME/.config/ai/never.txt`; with no list
the check says so and passes. Its message gives the place and never the
word. A hook does the same for a commit message (`just hooks` turns it on in
a clone).

Signing in with a ChatGPT plan comes later. Its tokens will then go in the
database, because the program writes them.

Each request carries the chat's id (`chat.uuid`): as the header
`X-Session-ID`, which the inference gateway needs, and as the vendor's cache key. Without
the cache key, requests read almost nothing from the prompt cache.

Tests use fake vendors: `just test` sends nothing to a real model. Real
requests are for probes only (`tools/probe.ts`), to learn how a vendor
behaves where its documents are silent:

- OpenAI: allowed, within reason. Keep a probe small, use a cheap model, and
  write down what it showed (`docs/api-audit.md`). A probe can go through
  the author's inference gateway, or through OpenRouter (`PROBE=openrouter`), which reaches
  OpenAI's plain API. The two routes do not behave the same.
- Anthropic (Claude): needs the owner's explicit approval each time.

Which route is for what:

- Day to day, EverChat runs through the author's inference gateway. That
  route removes the cache marks, and its cache finds a request by the cache
  key. The wire may carry code for what this route needs.
- The cache design is tested through OpenRouter, because the plain API
  respects every cache mark and reports cache writes. A change to where the
  marks go needs a probe there.

### Use Effect as much as possible

Write the new code with Effect. In particular:

- Model each part (the store, the memory, the vendor wires, the agent loop,
  the terminal, the hooks) as a service with a layer. A test can then replace
  any part with a fake.
- Give errors types (`Schema.TaggedError`), so that a failure such as a
  network error or bad model output is part of the function's type.
- Describe the data that crosses a boundary (database rows, vendor requests
  and replies, the config file, hook payloads) with `Schema`, and decode it
  at the boundary.
- Use Effect's resource scopes, fibers, and retries for open files, the
  database, running requests, and interrupts, not hand-written versions.
- Use Effect's own modules (for example `effect/sql`, `effect/cli`) before
  other libraries, where they fit.
- Do not write to stdout or stderr (`console.log`, `process.stderr`). EverChat
  is one process in a terminal, and such a line breaks the screen. Two modules
  may: `packages/local/src/main.ts`, and only when the screen is not up (the
  usage and what else `effect/cli` prints, the reason why the program could not
  start, and the inspector's address), and `packages/local/src/pipe.ts`, whose
  output is the standard output. The hosted entry,
  `packages/host/src/main.ts`, is a process of its own with no screen:
  it prints its address, the reason why it could not start, and its
  diagnostics in logfmt. To say something about the program's own work,
  log it with Effect (`Effect.logWarning`, `Effect.logError`), with the
  module's name as the annotation `source`. The logger writes it to the table
  `log` (`packages/core/src/diagnostics.ts`). That file also says where the
  logger's layer must go, so that every fiber has it.
