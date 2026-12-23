`packages/mariadb/` (`@everchat/mariadb`): the store on MariaDB, for a hosted
deployment (`docs/design.md`, "The database"). Today it holds the config
of the store and the interface of its credentials, the driver's client (a
socket, or TCP with verified TLS), the store's client over it, the lease
of the deployment with its fence of every write, the store on MariaDB (its
dialect of the shared store and the layers of `Chats`, the product's with
the start's check, the check of the stage and the lease), the list of the schema's tables and the start's check
of a schema against its files; the schema itself and the rights of its
user are `schema/mariadb/` and `schema/mariadb-admin/` at the root ("The
schema's files", "The rights"). The hosted entry that serves it is
`packages/host/src/main.ts` (`@everchat/host`). The root `AGENTS.md` holds
the rules for every file.

## Files and entries

- `packages/mariadb/` (`@everchat/mariadb`): the store on MariaDB. Its eight
  entries, no `.`:
- `./check` (`packages/mariadb/src/check.ts`): `check(texts)`, the start's
  check of the schema that the client's connection uses against each
  table's file, and of the server's binary log ("The start's check"), its error `WrongSchema` and the data
  of a difference (`Difference`), and `compare`, its comparison of two
  texts with no effect.
- `packages/mariadb/src/stage.ts` (no entry): `checkStage(stage)`, the
  comparison of the stage's name in the database with the config's ("The
  stage"), and its error `WrongStage`.
- `./client` (`packages/mariadb/src/client.ts`): `client(options)`, the
  layer of the driver's client (`@effect/sql-mysql2`'s `MysqlClient`, and
  so `effect`'s `SqlClient`), one pool, and its type `Options`: the server,
  either `socket` (the file's path) or `host`, `port` and `tls` (`{ ca? }`,
  the certificate authorities as PEM text, none for the system's list);
  the login, either `user` and `password` (a `Redacted` text; none for a
  user with no password), or `logins` (`Logins`, "A password that
  changes"); `schema` (none when the caller names none) and `pool` (the
  most connections, `POOL` = 10 with none). `withLogins(logins, attempt)`
  tries an opening of a connection again when its login was refused and
  `logins` has another one; `loginRefused(error)` says whether it was
  (1045). No other option has a default:
  no user, schema, path or host is in the code. `driverConfig(options)` is
  the driver's config that it builds: over TCP always TLS, verified
  (`rejectUnauthorized`, `verifyIdentity`: mysql2 checks the host's name
  only with it, and `minVersion` `TLS_MIN`, TLS 1.2), with no option to
  turn it off. A `socket` that does not start with `/` (empty, spaces, a
  relative path), an empty host or one with spaces at its ends, a port
  that is not a whole number from 1 to 65,535 and a pool that is not a
  whole number over 0 fail the layer's build with the driver's `SqlError`
  before the driver is called (the driver takes an empty socket or host as
  TCP to `localhost`, with no TLS). The layer's build runs the driver's
  `select 1`, so a server that does not answer fails it with the driver's
  `SqlError`, not a defect. The password is in no text of that error.
  `connectFault(error)` is one line for the administrator who starts a
  host, from that error's code alone: a wrong certificate authority, a
  certificate that does not name the host, a refused user or password, no
  right on the schema, a port that is closed, a server with no TLS, a name
  that cannot be looked up for now, a server that does not answer and one
  that is read-only each have their own. The driver's text is in none of
  them (it names the user and the address); a code with no line of its own
  is given with the reason's message.
- `./config` (`packages/mariadb/src/config.ts`): the config of the store
  ("The config and the credentials"): `decodeConfig(input, at?)`, its
  decode with `Schema`, its type `Config` and its error `ConfigRefused`
  (each fault a field's path and what is wrong); `Credentials`, the
  interface of the user and the password, with `Credentials.fixed`, and its
  error `CredentialsFailed`.
- `packages/mariadb/src/logins.ts` (no entry): `makeLogins(credentials)`,
  the login that each new connection takes, read again when the server
  refuses it ("A password that changes"), and `fixedLogin`; its constants
  `PAUSE` and `READ_MAX`.
- `./lease` (`packages/mariadb/src/lease.ts`): the lease of the deployment
  ("The lease"): the tag `Lease` (`owner`, `epoch`, `fence(sql)`, `lost`,
  `abandon`), `statements(sql, time)`, the take, the renew and the release
  on one client (`Statements`), `takeLease(statements, timing, waiting,
  stop)`, the holding in the caller's scope, and `holding(owner, epoch)`, a holding
  with no renew (the tests'); its errors `LeaseLost` (`epoch`, `how`) and
  `LeaseMissing`; `ROW`, `NOW` (the database's time in ms, when a
  statement reads it), the times (`Timing`, `TIMING`), and `idleOf(time)`,
  the sessions' bound on an idle transaction for a lease's time.
- `./session` (`packages/mariadb/src/session.ts`): `session(options)`, the
  store's client ("The store's client"): the layer of `effect`'s
  `SqlClient` alone, over `client(options)` with the same `Options`, through
  which every statement of the store goes, and the tag `Taken` (`threads`,
  the server's ids of its connections taken now); `sessionOver(logins, idle)`, the
  same over the driver's client in the context; each with `idle`, an
  optional bound in seconds on an idle transaction. It sets each connection's
  session, sends bytes as bytes and gives the errors the store's classes.
  Its constants: `SQL_MODE`, `SESSION` (the text that sets a session),
  `sessionText(idle)` (the same with the bound) and `CONSTRAINTS` (the
  errors that are a `ConstraintError`); `errnoOf(error)` reads the server's
  number of an error under its reason, `lostConnection(error)` says whether
  it is of a connection lost or not made, and `matched(header)` the count
  of the rows that an update matched.
- `./store` (`packages/mariadb/src/mariadb.ts`): the store on MariaDB ("The
  store on MariaDB"): `mariadbDialect(lease)`, MariaDB's `Dialect` of the
  shared store (`@everchat/sqlite/sql`) with the lease of the process;
  `checkedStore(options, texts, stage, timing)`, the product's, in two
  steps. The first is the effect itself: the driver's client, the store's
  client, the start's check of the schema against `texts` (`WrongSchema`),
  then the check that the database names the stage `stage` (`WrongStage`,
  or `LeaseMissing` with no row). It gives a `Checked`, whose `take(waiting)`
  is the second: the take of the lease on a client of its own, one
  connection, with `waiting` for the line of the wait; then `Chats` and
  `Lease` (a host ends at the lease's loss). A host opens its port between
  the two. `checkedFromConfig(config, texts)`, the same from a `Config`
  (its `lease` for the times), with `Credentials` and `FileSystem` (the
  authorities' file; `CaUnreadable`); `chatsLayer(options, texts, stage)`,
  the two steps as one layer, for the tests; and `chatsLayerNoDatabase`, `Chats` over the `SqlClient`
  and the `Lease` in the context, with no check, for the tests and the
  comparison. No layer of `Store` or `Reads` for one chat
  of a file: MariaDB serves only through `Chats`.
- `./tables` (`packages/mariadb/src/tables.ts`): the maker of the
  schema's files from the one description of the tables
  (`@everchat/core/tables`, "The schema's files"). `TABLES`, the names of
  the 20 tables, in the description's order (an order in which each
  table's references are there before it), and their type `Table`;
  `TYPES`, each type of the description as MariaDB writes it; `OPTIONS`,
  the line of each table's options; `showCreate(table)`, the server's
  `show create table` text of a table; `createTable(table)`, a file's
  text; and `files()`, each file's text by its table's name. It imports no
  file of `schema/`: the recipe `just schema` writes them
  (`tools/schema.ts`), and a caller of the start's check gives the texts
  as a value.
- `./testing` (`packages/mariadb/tests/server.ts`): the tests' help, as
  sqlite's `./testing` is: `start`, which starts a private MariaDB server
  for a test ("The servers of the checks"), with options of `mariadbd`
  that a case adds after the helper's own (the check's `--log-bin`), and
  makes the store's user on it (`USER`, `everchat`, with the tests'
  `PASSWORD`). A file under the package's
  `tests/` is a test to `tools/graph.ts`, so it may import any built-in.
- `./testing/schema` (`packages/mariadb/tests/schema.ts`): the tests' help
  of the schema, the one way in which a test gets one (the package's, and
  the hosted entry's end to end, `packages/host/tests/hosted.test.ts`):
  `texts()`,
  each table's file by its name; `seed(stage)`, the seed's text after the
  variable that names the stage (`STAGE`, `acme_dev`, by default); and
  `grants()`, the grants' text; and
  `make(server, name)`, which makes the schema `name` on a server of
  `tests/server.ts` (as its root), runs each table's file in the order of
  `TABLES` with `foreign_key_checks = 1`, then the seed, then the grants,
  all in one run of the client; a failure names the table's file, the
  seed or the grants, by the line that the client names.
- `packages/mariadb/tests/harness.ts` (no entry): `mariadbHarness()`, the
  `Harness` of the store's contract on MariaDB, with `open(server)` and
  `close()` of the server that its new places are on ("The contract on
  MariaDB"). It makes a schema from `texts()`, `seed()` and `grants()`
  itself, on its own connection, and gives the lease's row to the harness's
  holding (`HOLD`: the owner `harness`, the epoch 1, an `until` far away).
  `HELD`, the layer of that holding, which its stores take (a place is a
  schema of its own, and the suites open a place's reads inside its store):
  so every write of the suites passes the fence.
- The tests of one module sit next to it, in `packages/mariadb/src/`; the
  helper's own tests are `packages/mariadb/tests/server.test.ts`. The tests
  of the schema's files are `packages/mariadb/src/tables.test.ts`, and those
  of the start's check `packages/mariadb/src/check.test.ts`, and those of
  the store's client `packages/mariadb/src/session.test.ts`, and those of
  the store `packages/mariadb/src/mariadb.test.ts`; the config's
  `packages/mariadb/src/config.test.ts`, the logins'
  `packages/mariadb/src/logins.test.ts`, the lease's and its fence's
  `packages/mariadb/src/lease.test.ts`, and the user's rights
  `packages/mariadb/src/grants.test.ts`. The store's contract
  runs on MariaDB in `packages/mariadb/src/store.test.ts` (the store's
  cases and the reads' cases) and `packages/mariadb/src/tenant.test.ts`
  (the cases of two tenants, and MariaDB's own: the shape and the
  cascade).

## What it is not

Each of these is a later bead of the plan of the store on MariaDB
(ec-dwjz):

- No SQL of the store of its own. The shared store is `@everchat/sqlite`'s
  entry `./sql`; the package gives it MariaDB's dialect (`./store`). The
  driver's client (`./client`) sets nothing of the session; the store's
  client (`./session`) sets it, and holds no SQL of the store and no
  dialect.
- No implementation of `Credentials` but the fixed one: `@everchat/aws` has
  the one that reads AWS Secrets Manager, and the hosted entry the one that
  reads its environment.

## Its imports

The package's code imports `effect`, `@effect/sql-mysql2`, `@everchat/core`
and the shared store (`@everchat/sqlite/sql`), and nothing else: no other
file of sqlite (not its layers over a file, not its driver), nothing of
local, openai, codemode, the server, mcp or wakeups, and no module of Bun
or of Node but `node:net`. `tools/graph.ts` holds it:

- The package's files (not its tests) may import one built-in module,
  `node:net`: `./client` opens the driver's sockets itself, so that each
  connection takes the login of now.
- They may reach only `packages/core/` and `packages/sqlite/src/sql.ts`,
  besides the package's own files.
- The rows of the core, sqlite, codemode, server, mcp, wakeups, stack and
  local there forbid `packages/mariadb/`, so only `@everchat/host` (its
  hosted entry, `packages/host/src/main.ts`) and `@everchat/aws` (the
  config's file alone) may import the package today. The
  package's tests import no other package of the workspace but the core and
  sqlite.

The type program `packages/mariadb/tsconfig.json` checks its sources and
its tests with the Bun types. The driver's declarations need Node's types,
and the store will send an id as a `Buffer`. So the package has no guard
with no types: the list of built-ins of `tools/graph.ts`, which gives the
package's files `node:net` alone, is what refuses another module of Bun or
of Node there. Its
tests may import any of them.

The driver, `@effect/sql-mysql2` 4.1.2 (MIT), brings 11 packages into
`bun.lock`. None has an install script or native code:

| Package | Version | Licence |
| --- | --- | --- |
| `@effect/sql-mysql2` | 4.1.2 | MIT |
| `mysql2` | 3.24.6 | MIT |
| `aws-ssl-profiles` | 1.1.2 | MIT |
| `generate-function` | 2.3.1 | MIT |
| `is-property` | 1.0.2 | MIT |
| `iconv-lite` | 0.7.3 | MIT |
| `safer-buffer` | 2.1.2 | MIT |
| `lru.min` | 1.1.5 | MIT |
| `named-placeholders` | 1.1.6 | MIT |
| `sql-escaper` | 1.5.2 | MIT |
| `long` | 5.3.2 | Apache-2.0 |

**The pin.** The root `package.json` pins `sql-escaper` at 1.5.2
(`"overrides"`). `mysql2`'s range (`^1.5.1`) would take a release of the
last days, and new code in the escape of SQL text waits the root
`AGENTS.md`'s 14 days ("Be modular"). The pin goes when `mysql2`'s own
range starts at a version that the registry has had for 14 days, or when
the package moves to a `mysql2` that needs a newer one.

## The servers of the checks

`packages/mariadb/tests/server.ts` starts a private MariaDB server for a
test, from a server's Nix output path (`start(server, under)`):

- in a new directory under the one that the caller gives (the test's
  temporary directory), with its data, its logs and its temporary files
  inside it;
- on a socket file in that directory, with no TCP port
  (`--skip-networking`; a case that needs one gives the options for it:
  `packages/host/tests/hosted.test.ts`), and with no option file of the
  machine (`--no-defaults`);
- as a server whose root has no password and reaches only the socket;
- with the store's user, `everchat` (`'everchat'@'%'`, the tests'
  password `PASSWORD`), made once the server answers, with no right until a
  schema's grants (`tests/schema.ts`).

It gives the socket's path, the version, `query`, which runs SQL as root
with the server's own client, `down` and `up`, which end the server and
start it again on its data, and `stop`, which also removes the server's
data directory (its log and `tmp` stay). `serverPaths` reads the servers'
paths from `EVERCHAT_MARIADB`, separated by spaces.

The install and the server take `STORAGE`: options that change only when
and how InnoDB writes to its files, never what a statement answers or
refuses (no `sql_mode`, isolation, lock's wait, character set, collation
or check of keys). The log is written and flushed about once a second,
not at each commit; there is no doublewrite buffer; a table's `.frm` is
not synced; the log is 4 MiB; InnoDB syncs no file
(`flush_method=nosync`). That one has `loose-`, since 11.8 calls it
deprecated: a later version that drops it starts with a warning. A crash
of a test's server can lose its last second of commits, or tear a page:
no test starts a server again after a crash, only after a clean end
(`down`), which loses nothing.
`innodb_file_per_table` keeps its default (on): off, it changes an answer
(InnoDB refuses a `ROW_FORMAT=COMPRESSED` table, 1005 with errno 140), and
the whole tier took 107 s with it off and 111 s with it on (at a load of
about 2).

With `EVERCHAT_MARIADB_TEMPLATES` set (a directory that the recipe makes
for one run), the install runs once for each server path, into that
directory, and each start copies that data directory in place of an
install of its own. The copy is made in a new directory and renamed when
whole, so a start never copies a half-made one; two processes that make it
at one time end with one. Unset, each start installs. The cases of
`tests/server.test.ts` prove the install itself, so that file unsets it;
the copy has no case of its own (ec-7.1): each run of the tier starts its
servers from it.

`just test-mariadb` (and `just alone` for a file of the package) runs with
`TMPDIR` in a new directory, the run's scratch (`tools/scratch.sh`): on
`/dev/shm`, a file system in memory, when the machine has it writable,
else under `$TMPDIR` (or `/tmp`). It removes that directory at its end,
and a later run removes one that a SIGKILL left, once its lock is free
(the recipe's shell takes it, and its children, Bun first, hold it; what
Bun starts ends with Bun). The templates are in it. Its pages count against the memory
cap of a test run, which is why the stop removes the data. On a disk, the
scratch's name adds 11 bytes to a socket's path, and the server's names
(`m-XXXXXX`, the socket `s`) save them. Two test files run at one time
(`bun test --parallel=2`), each isolated; a file starts one server at a
time.

A test of the package that needs a server imports the helper from
`../tests/server.ts`, runs its cases for each path of `EVERCHAT_MARIADB`,
and skips them, with a name that says so, when the variable is not set
(the unit tier, the scoped check). `just test-mariadb` gives the pinned
servers from Nix, and runs every test of the package: at the depth `full`
(the landing's) on 10.11, and the files whose cases differ by version
(`mariadb_both` of the `justfile`: `src/session.test.ts`,
`src/mariadb.test.ts`) on 11.8 too; at the depth `deep` every file on
10.11 and 11.8 (the root `AGENTS.md`, "Checks").

The helper's rule: no server and no client outlives its test. The kernel
kills the server, and each run of the server's client, when the process
that started it dies, also by SIGKILL (`setpriv --pdeathsig`); the
installer of the data directory runs in a process group of its own, under a
watcher that kills the group at the caller's end. A test stops each server
that it started, in a `finally`. The head of the helper holds the whole
rule and the closed list of the processes that it starts.

## The schema's files

The schema of the store on MariaDB at the mark 11 (`docs/schema.html`) is
a set of files at the root of the repository, not in the package. The
files of the tables are made: one description of the tables in TypeScript
(`packages/core/src/tables.ts`, the entry `@everchat/core/tables`) makes
both schemas, SQLite's at run time and these files by the recipe
`just schema` (`tools/schema.ts`). The description is in the core because
both stores read it, and `tools/graph.ts` lets this package reach only
`packages/core/` and `packages/sqlite/src/sql.ts`, and the core may import
no store; it is data, with no import.

- `schema/mariadb/` is `skeema`'s tree, and holds only what `skeema` reads.
  `schema/mariadb/.skeema` names the server by the variables of the
  administrator's environment (`host=$EVERCHAT_DB_HOST`,
  `port=$EVERCHAT_DB_PORT`, `user=$EVERCHAT_DB_USER`), with no `flavor`:
  `skeema` reads it from the server, and a hosted deployment's version is
  not the repository's to name. `schema/mariadb/everchat/.skeema` names the
  schema (`schema=$EVERCHAT_DB_SCHEMA`, `temp-schema=$EVERCHAT_SKEEMA_TMP`),
  its character set and collation, and `ignore-table`, which leaves alone
  each table whose name does not start with `everchat_` (a hosted
  deployment may share the schema with other tables). Its three lint lines
  each state a choice of the page: `allow-charset=utf8mb4,ascii` (the
  character set of `sender_key`), `allow-auto-inc=bigint` (the ids, a
  `bigint auto_increment`) and `lint-reserved-word=ignore` (the column
  `call`, which a statement always quotes). No file names a host, a port, a
  user, a schema or a password.
- `schema/mariadb/everchat/everchat_<table>.sql`, one for each table,
  written by `just schema` (`createTable` of `src/tables.ts`): its bytes
  are the server's `show create table` text of the table in a fresh
  schema, then `;` and one newline, and nothing else (no comment, no `use`,
  no second statement): the form that `skeema format` writes. The text is
  the same on 10.11 and on 11.8, since each table states its collation:
  `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin
  ROW_FORMAT=DYNAMIC`. The server's form, which the maker follows: an
  integer's width (`bigint(20)`, `int(11)`, `tinyint(4)`); the keys in the
  order PRIMARY, the unique keys with no column that may be null, those
  with one, the plain indexes, then the index that the server adds for
  each reference that no other key's first columns cover, named as the
  reference; the references in the order of their names; then the checks.
  Each reference is named `everchat_<table>_<column>_fk` (its last
  column); each check `everchat_<table>_ck<n>`, n from 1 in the order of
  the table's columns, as SQLite's checks of section 8. An id
  (`everchat_tenant.id`, `everchat_chat.tenant`, `everchat_chat.uuid`) is
  `varbinary(16)` with the check `octet_length(<id>) = 16`, as SQLite's
  `length(<id>) = 16`: a value of more than 16 bytes is refused in strict
  mode (1406), which the store's session sets, and a shorter one by the
  check (4025). `binary(16)`, the type of the mark 9 and before, padded a
  short one with zero bytes, and the start's check refuses it ("The
  start's check"). No view, no trigger, and no check across columns: those
  rules are the core's (`docs/schema.html`, section 1).
- `schema/mariadb-admin/` holds the administrator's statements that are
  rows or rights, beside `skeema`'s tree (whose `lint` warns of a file of
  rows): `grants.sql`, the rights of the store's user ("The rights"), and
  `seed.sql`, the 8 rows of `everchat_kind` (the ids and names
  of `KINDS`) and the lease's row, with the stage's name from the
  administrator's variable `@everchat_stage`, which has no default ("The
  stage"); and the two deletions, `deletechat.sql` and `deletetenant.sql`
  ("The deletion of a chat or a tenant"). The seed names no schema (the administrator's client does), and it
  can run again: it adds each row that is not there, changes no row that
  is, and gives no error. It is no `insert ignore` (which cuts a text with
  no error), no `replace` and no upsert.

An administrator applies them: `skeema push` in `schema/mariadb/`, then the
seed with the stage's name, then the grants (once the user is there);
`docs/deploy.md` has each command, and the way with no `skeema`. The server build never changes the schema. No `.sql` file is under
`packages/`: Bun runs a `.sql` file as code when a file loads it in some
ways, so `tools/graph.ts` has no rule for one, a `.sql` file under a
package is a fault of `just check`, and no file of a package names one by
an import.
A test reads the files by their path from the root (`tests/schema.ts`).

**A change of the schema is a change of the description**
(`packages/core/src/tables.ts`), then `just schema`, which writes the
files of `schema/mariadb/everchat/` and the block of the page's section 8,
in the same commit. `just check` fails while a file differs from what the
description makes, as with a lock file (`bun tools/schema.ts --check`: a
file that differs, is missing, or names no table of the description). The
tests of the maker (`src/tables.test.ts`): with no server, each file is
`createTable` of its table, the names are the description's and SQLite's,
each type's text in both stores is a literal, and one whole file
(`everchat_chat`) is a literal; on each server of the depth, a schema made
from the files gives, for each table, a `show create table` text equal
byte for byte to its file (the proof of the form on 10.11 and 11.8), and
an id of 0, 1, 15 or 17 bytes is refused. The tests of the recipe and its
check are `tools/schema.test.ts`.

## The store's client

Every statement of the store on MariaDB goes to the server through
`session(options)` (`src/session.ts`), the layer of `effect`'s `SqlClient`
alone, made with `SqlClient.make` over the driver's connections (its
`reserve`, one connection of the pool for each statement outside a
transaction and one for each transaction) and with the driver's compiler.
The driver's own tag is not given out, so no statement goes around it, the
transaction's `BEGIN`, `COMMIT`, `ROLLBACK` and savepoints included. The
shared store (`@everchat/sqlite/sql`) has one form for both databases; this
layer holds what MariaDB's driver does otherwise. Its rules:

- **The session (R13).** Each connection that runs a statement of the layer
  has, before it: `sql_mode` exactly
  `STRICT_ALL_TABLES,SIMULTANEOUS_ASSIGNMENT,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION`
  (`SQL_MODE`; the server writes the words in its own order),
  `sql_quote_show_create = 1`, `time_zone = '+00:00'`, autocommit on, and
  the isolation READ COMMITTED. It holds for every connection of a full
  pool, for one that the pool makes later (after one was lost), and inside
  a transaction. With `idle` (`checkedStore` gives the store's client the
  lease's `idleOf`), `idle_transaction_timeout` too: the server ends a
  connection whose transaction waits that long with no statement, and
  rolls it back, so a process that stopped inside a write holds its locks
  (the fence's, the chat's) no longer. Not
  `idle_write_transaction_timeout`: on 10.11 and 11.8 a transaction with
  only locking reads (the fence) is not a write to the server, which does
  not end it. The layer sends `SESSION` (two `set` statements in one
  text; three with `idle`) at a connection's first use, and keeps the connections that have
  run it, by mysql2's connection of the pool, held weakly: one round trip
  more at a connection's first use, none after it. A driver whose
  connection it cannot read so would cost one more round trip for each
  statement, with the same session. A statement of the store that changes
  the session sets it back (the start's check does).
- **READ COMMITTED.** Each write locks its chat's row first (`beforeWrite`,
  "The store on MariaDB"), so the writes of one chat run one after
  another, and a snapshot of a whole write would buy nothing (a read-only
  snapshot of the reads keeps one: `snapshotBegin`). Each
  plain read sees what committed before it: a pick that another connection
  made is read after its insert's 1062, inside a transaction too, and on
  11.8 a locking read of a row that changed after the transaction's first
  read gives the new row, not 1020 (11.8's `innodb_snapshot_isolation`
  gave it under REPEATABLE READ; `src/session.test.ts` reads the new row on
  both versions). READ COMMITTED needs a binary log by rows: with the
  binary log on, InnoDB refuses its writes under `binlog_format`
  STATEMENT, so the start's check refuses such a server ("The start's
  check").
- **Bytes out (R19).** A parameter that is a `Uint8Array` goes to the server
  as bytes, at any depth that the store gives one: a value of a statement,
  of `sql.insert`, of `sql.in`. The driver sends a `Buffer` as a blob and
  another `Uint8Array` as a text of the connection's character set: a
  binary column stores it the same, but a value alone in a statement is
  compared under a collation (`A` equals `a`) and comes back as a text. So
  the layer gives it a `Buffer` over the same memory. A text, a number and null go as the driver sends them.
- **Bytes back (R19).** A `Buffer` in a row comes back as a plain
  `Uint8Array`, a copy of its bytes.
- **The errors' classes (R23).** The reason of the `SqlError` of errors
  1451 and 1452 (a refused reference) and 4025 (a failed CHECK) is a
  `ConstraintError`, as SQLite's are to the store's contract; the driver's
  cause stays under it, with its `errno` and its text (`errnoOf`). Error
  1062 (a duplicate key) keeps the driver's `UniqueViolation`, the class
  that SQLite's driver gives a UNIQUE refusal, so the two stores fail
  alike, its `errno` readable in the same place. A connection that was
  lost or could not be made (`lostConnection`), in a statement or before
  one, is a `ConnectionError`, which the driver gives as an `UnknownError`
  in most cases, and so is a login that the server refused (1045, the
  driver's `AuthenticationError`): the credentials are read again, so a
  later try may pass. Errors 1213 (`DeadlockError`), 1205
  (`LockTimeoutError`) and each other keep the driver's class, their `errno`
  readable in the same place. `unreached` of `@everchat/core/store` reads the
  classes `ConnectionError`, `LockTimeoutError` and `DeadlockError`, and a
  host then answers `503 busy` and not `500`.
- **The end of a transaction (R18).** A write of the store is flat: its
  statements one after another in one fiber, no savepoint, and none after
  a failure (`packages/sqlite/AGENTS.md`, "The flat writes"). A
  transaction of the layer that fails is rolled back on its own
  connection, and the pool's next statement runs: after a body's own
  failure, after a deadlock (1213, the server's victim) and after a lock's
  wait past the session's `innodb_lock_wait_timeout` (1205). The layer
  keeps, for each taking of a connection (a statement outside a
  transaction, or a transaction), whether its transaction ended, and puts
  right three things that the server and the driver do. Their caller is
  each write of the store (`writer`, the launch of `open`, `Chats.make`):
  - After 1213 (`ENDS`) the server has rolled the whole transaction back.
    A later statement of the taking is not sent, and fails with that
    error: a step that caught it and went on would write in autocommit.
    Effect's `ROLLBACK` is not sent either (`isTransaction` gives no).
    On 1205 the server (with its default `innodb_rollback_on_timeout`
    off) takes back the statement alone, so the `ROLLBACK` is sent.
  - A lost connection (the driver's error with `fatal`: a killed
    connection, a server gone) ends the taking as 1213 does: the server
    rolls the transaction back as it drops the connection, and Effect's
    `ROLLBACK` on that connection would fail, which Effect makes a
    defect, so the write would not fail with its `StoreError`. So the
    transaction fails with the driver's error, typed.
  - An interrupted statement (a turn's stop, a timeout) ends the taking:
    the driver kills it and drops its answer, and the layer cannot tell
    whether the server did it, took it back or ended the transaction. A
    later statement of the taking fails with the layer's own error
    (`UnknownError`, no errno), Effect's `ROLLBACK` is not sent, and the
    taking's end, before the driver gives the connection back to the pool,
    sends a plain `ROLLBACK` (which the server takes when no transaction
    is open too); if that fails, the connection is broken and the pool
    drops it. So an interrupted write leaves no transaction open on a
    pooled connection, and its fiber ends interrupted, with no defect.
- **No stream.** The store runs none: a stream of the layer fails with the
  layer's error.

It holds no statement of the store, no dialect and no `Chats`, no limit of
a lock's wait of its own (the server's holds), and no TCP and no TLS.

## The store on MariaDB

`src/mariadb.ts` gives the shared store (`@everchat/sqlite/sql`, its one
form for both databases: `packages/sqlite/AGENTS.md`, "The one form")
MariaDB's `Dialect`, `MARIADB`, and the tag `Chats` over it: a hosted
deployment's chats are made, opened and read on a MariaDB server through
`Chats`, and only through it. Its rules:

- **`pickOf`** gives a pick's id: a select of the id by its four columns;
  with no row, a plain insert, then the select; when that insert fails
  with 1062 (`inserted` of the shared store: the driver's `UniqueViolation`),
  the pick came in from another connection, which committed it (the
  insert waited for that). The select then gives its id, inside a
  transaction too: the session's READ COMMITTED reads what committed
  before it, and a reference to the row is no conflict of a snapshot (no
  1020 on 11.8). 1062 ends only its statement, so the write runs once.
  Never `insert ignore` (it cuts a text with no error), never `on duplicate
  key update` (the rights of a hosted deployment's user refuse it).
- **`putView`** writes a view's row by its key `(chat, name)`: an update by
  the key; when the key matched no row, an insert; when that insert fails
  with 1062, the update again. "No row" is the count of the rows that the
  key matched (the driver's `affectedRows`, under mysql2's default flag
  `FOUND_ROWS`), not of the rows that changed: a second write of the same
  values is one update, leaves one row and gives no error.
- **`version`** fails with a `StoreError` that says that the store on
  MariaDB has no such number (`Reads.version` is SQLite's `data_version`).
- **`ownerLive`** is false, with no probe of a pid or a host: a launch that
  is not ended is of a process that held the lease before, and `open`
  closes it as a crash and takes the chat. Only the holder of the lease
  does so: the launch's transaction of `open` begins with the fence ("The
  lease"), so a process that does not hold it closes no launch, and its
  `open` fails with a `StoreError` (op `lease`).
- **`snapshotBegin`**, the text that begins a snapshot's transaction
  (`Reading.snapshot`), is `set transaction isolation level repeatable
  read; start transaction read only`. The session reads at READ COMMITTED,
  where each statement of a snapshot would see what committed before it:
  the host's snapshot of a chat (`cutSnapshot` of the server: its `seq`,
  its count, its messages, its running turn) could hold a message that a
  later event gives again. `set transaction` without `session` holds for
  the next transaction alone, so the writes stay at READ COMMITTED. The
  snapshot's state is the one of its first read. The contract's case "a
  snapshot is one state of the database" commits a message between the
  snapshot's reads; with READ COMMITTED it fails on both versions.
- **`beforeWrite`** is the first statements of each write's transaction.
  First the fence (`Lease.fence`, "The lease"): the lease's row, read with
  a shared lock; when it is not this holding's, it fails with a
  `StoreError` (op `lease`, its cause the `LeaseLost`), the transaction
  rolls back, and the write writes nothing. Then, given a chat: `select id
  from everchat_chat where id = ? and tenant = ? for update`, the lock of
  the chat's row by its id and its tenant. With no such row it fails with
  a `StoreError` (op `lock`: the chat is not there), and the write writes
  nothing. Given null (the launch's transaction of `open`, and
  `Chats.make`) it sends the fence alone.
- **An id.** The schema holds an id's 16 bytes (`varbinary(16)` with a
  check of its length; "The schema's files"). The store's edge holds it
  first: `Chats.make`,
  `Chats.store` and `Chats.reads` take a tenant and a chat as texts and
  make 16 bytes only of a UUID (`parsed` of the shared store). A tenant or
  a chat that is no UUID fails `make` with its `StoreError`, and `store` and
  `reads` with `NoChat`, and writes no row.

The writes of one chat run one after another: each takes the chat's lock
as its first statement, and its reads after the lock see what the write
before it committed. So a row that changes by a rule of the core (the
shared store's `transition`) is read with a plain select by its key, and
needs no lock of its own: the chat's lock holds it. 20 calls of
`pendCall` (and of the commits that tell an approval or fire a wake-up)
at once on one chat give the answers of the same calls one after the
other, with no error of the server.

What the first version does not have:

- No second run of a transaction after 1213, 1205 or a lost connection:
  the write fails with a `StoreError` whose cause holds the driver's
  error, and wrote nothing. A lock's wait ends at the bound of the store's
  sessions (`lockOf`, "The lease").
- No limit `store` (SQLite's `Database.Limits`): a call waits as long as
  the server's own waits, and a wait for a connection of a full pool as
  long as mysql2's queue (no bound).

## The config and the credentials

`src/config.ts` decodes the config of the store with `Schema`
(`decodeConfig`), at the boundary; the person writes it, the program only
reads it, and it holds no secret. The form, each field required:

- `server`: one of two. `{ socket }`, the absolute path of the server's
  socket file; or `{ host, port, tls }`, a server over TCP: `host` its
  name (not empty, no space), `port` a whole number from 1 to 65,535, and
  `tls` an object with `ca` optional, the path of a PEM file of the
  certificate authorities (none: the system's list).
- `schema`: the schema's name, 1 to 64 letters, digits or `_`.
- `stage`: the name of the stage that the host serves, 1 to 64 letters,
  digits, `_`, `.` or `-` ("The stage"). It may differ from the schema's
  name.
- `pool`: the most connections of the store, from 1 to `POOL_MAX` (256).
  The lease has one connection more, on a client of its own.
  So the user `everchat` needs room on the server (its
  `MAX_USER_CONNECTIONS`, and the server's `max_user_connections` and
  `max_connections`) for 3 × (`pool` + 1) connections. In a rolling
  deploy, two processes are up at once, and each has its store's pool
  and the lease's connection: 2 × (`pool` + 1). The rest is for the ends
  of statements: the driver cancels each interrupted statement
  (`KILL QUERY`) over a one-off connection of its own, and at the end
  every connection of the old process can have one statement in flight:
  `pool` + 1 more. `abandon`'s `kill connection <id>` ("The lease") runs
  on the lease's connection, so it waits until a renew that blocks there
  is cancelled. With no room, these wait past
  the host's bound at a signal (`LAST_MAX`, 2 s), and the process ends
  before them: the statements stay on the server with their locks (the
  fence's shared lock among them) until the server's
  `innodb_lock_wait_timeout` ends them. That costs time only: no second
  writer comes of it, because the next process's take waits for those
  locks and for the lease's row.
- `lease`, optional: the lease's times in ms ("The lease"), `time` from
  1,000 to 600,000, `renew` from 100 to 300,000 and at most half of `time`,
  `wait` from 50 to 60,000, each a whole number. With none, `TIMING`: 30 s,
  renewed every 5 s, a take tried every 1 s.

TLS over TCP is always on and verified ("Files and entries", `./client`):
`tls` is required with `host`, `tls: false` is refused, and a field that is
not in the list is refused at any depth (`rejectUnauthorized`, `verify`,
`insecure` too). A fault is the field's path and what is wrong, never a
value. A field's name is the caller's text: one that is not plain (a
letter or `_`, then letters, digits or `_`, at most `NAME_MAX`, 64) is
quoted, escaped (each character outside printable ASCII as `\uXXXX`) and
cut at 64 characters (`fieldName`, `fieldPath`), so a key with a line
break adds no line where the fault is printed. The server's name is checked against its certificate, so a
deployment names its server by the name of its certificate, not by an
address.

`Credentials` is the interface of the user and the password (`get`, which
reads them as they are now), as the design says ("One database user"). The
hosted entry has two: a secret of AWS Secrets Manager (`@everchat/aws`), or
two variables of its environment (`packages/host/src/main.ts`).
`Credentials.fixed` gives fixed ones (the tests').

`checkedFromConfig(config, texts)` (`./store`) is the store of a config:
the credentials, the authorities' file (read by `FileSystem`;
`CaUnreadable` names the field and the platform's reason), then
`checkedStore`.

## A password that changes

A deployment may give the store's user a new password while the host runs
(a rotation). The server asks for a password only when a connection opens,
so the open ones stay, and each new one needs the new password.

- **One login for the process** (`src/logins.ts`, whose head says each
  rule). The store's pool and the lease's own client share one `Logins`,
  read from `Credentials` at the start. The driver's config names no user
  and no password: mysql2's option `stream`, the function that opens a
  connection's socket, writes the login of now into that connection's
  config (`src/client.ts`, `opened`). So the pool stays the same one with
  the same bound, and the driver's one-off connections (`KILL QUERY`) take
  the new login too.
- **A login that the server refuses** (1045) makes the store read the
  credentials again. With another login, the connection is tried again at
  once. Many connections refused at one time read them once.
- **A password that stays wrong.** After a read that gives the same login,
  or that fails, a new connection is refused on this machine, with the
  same error and no request to the server, but one for each `PAUSE` (2 s),
  whose refusal reads the credentials again. A read ends after `READ_MAX`
  (10 s) at the latest. An open connection goes on.
  A login that the server never took, at a start, is not read again: the
  start ends with its one line.
- **What a caller sees.** A connection that could not be made: the host
  answers `503 busy` and a client tries again, and the lease's renew is
  tried again until the lease's time ends. So the lease lives through a
  rotation, also when its connection ends in it. It is lost when its
  connection ends and the credentials do not give the right password
  before the lease's time (30 s by default) is over: the host then exits
  with code 1.
- **What it says.** One line for each read again, on the loggers of the
  process and not of a chat (a chat's go to the store), with neither the
  user nor the password.

Its limits:

- The driver ends an interrupted statement over a connection of its own,
  and drops that connection's error. When it is the first new connection
  after a rotation, it is refused: the driver then waits up to 5 s,
  destroys the statement's connection, and the statement runs to its end
  on the server. The next new connection of the pool learns the new login.
- A rotation that takes turns between two users works for the login. Each
  of the two needs the rights of `grants.sql`, and neither may end a
  connection of the other: a statement that began before the change and is
  interrupted after it is not ended on the server, as above.
- A start in the seconds of a rotation in which the server has the new
  password and the secret the old one ends with code 1, as with a wrong
  password: the deployment starts the host again.

The cases: `src/logins.test.ts` (the counts of the reads and of the logins,
as the server counts them; no text holds a password), and the hosted
entry's (`packages/host/tests/hosted.test.ts`: the change under a turn in
flight).

## The stage

A stage is one copy of a product, with a schema of its own (`acme_dev`,
`acme_qa`). The lease's row holds its name (`everchat_lease.stage`), and
the host's config names the stage that the host serves (`stage`). At each
start, after the start's check of the schema and before the take of the
lease, `checkStage` (`src/stage.ts`) compares the two as they are written.
Another name, or an empty one, fails the start with `WrongStage` (the
hosted entry: code 1 and one line that gives both names); with no row it is
`LeaseMissing`. So a host of `acme_qa` on a restored backup of `acme_dev`
ends before it takes the lease or writes anything. The check is made once:
a name that changes under a host that serves is seen at its next start.

The name is the administrator's. The seed takes it from the variable
`@everchat_stage`, with no default: with the variable not set or empty, the
server refuses the row (error 1048).

    mariadb --init-command="set @everchat_stage = 'acme_dev'" <schema> < schema/mariadb-admin/seed.sql

The store's user reads the name and may not update it ("The rights"), and
no statement of the store writes it: the column does not change, in the
description's sense (`changes`).

**A database copied from another stage.** The chats of the first stage are
in the copy, and a host that serves it goes on with their cut turns when it
loads them. An administrator who wants that clears the copy, in its schema,
while no host runs on it:

    update everchat_lease set stage = 'acme_qa' where id = 1;

A copy whose chats must not be there is no case for this update: delete its
tenants first ("The deletion of a chat or a tenant"), or make the schema
new from its files.

The cases: `src/mariadb.test.ts` (another name, another letter case, none,
no row; the lease's row untouched), `src/tables.test.ts` (the seed with no
variable), `src/grants.test.ts` (the update refused, 1143),
`src/stage.test.ts` (the error's text), and the hosted entry's.

## The deletion of a chat or a tenant

The host deletes no chat, and its user has no right to. An administrator
does it, with the server's own client `mariadb`, as a user with `SELECT` and
`DELETE` on `everchat_chat` and `everchat_tenant` (the cascade needs no
right on the tables under them), in the deployment's schema:

    mariadb --init-command="set @everchat_chat = '<UUID>'" <schema> < schema/mariadb-admin/deletechat.sql
    mariadb --init-command="set @everchat_tenant = '<UUID>'" <schema> < schema/mariadb-admin/deletetenant.sql

Each prints one line: what it deleted, or `nothing changed`, with the UUID
that no chat (or no tenant) has. It is for ever. A chat's deletion takes
every row of the chat, in each table that has the column `chat`, by the
references' cascade, in one transaction. A tenant's takes its chats one
after another, each in a transaction of its own, then the tenant's row; one
that failed in the middle is run again.

**What stays:**

- the backups of the schema, and the server's binary log, until they
  expire: a restore brings the chat back;
- the shared list of picks (`everchat_pick`), which holds names of models
  and nothing of a chat or a tenant; and, after a chat's deletion, its
  tenant's row;
- what is outside the database: what the model's vendor kept of the
  requests, and the copies that clients hold.

A replica deletes the rows as the server does.

**While the host serves.** It may run then, also with the chat loaded and a
turn in flight. Each write of the store locks the chat's row first ("The
store on MariaDB"), finds none and writes nothing, and a new launch of the
chat is refused by its reference. The host answers for the chat as for one
that was never there: `404` on each route, and `no_chat` to a `say` on a
socket that was open (`docs/host.md`, section 5). An event stream or a
socket that was open is not closed by the deletion: it gets no event more,
and ends at its token's end at the latest. A request that the turn sent to
the vendor before is not taken back. The backend must first stop to make
tokens and chats for what goes: `Chats.make` makes the row of a tenant that
is not there.

**What waits for it.** Until its transaction commits, a write of the host
into the deleted chat waits, and so does one into the chat whose rows are
just before it (InnoDB's cascade locks the gap between them, at READ
COMMITTED too); a write into another chat does not wait for it. A write
that waits holds the fence's shared lock, so the lease's renew waits behind
it, and each later write of every chat behind the renew. So a wait ends at the bound of the
store's sessions, a tenth of the lease's time (3 s for 30 s; `lockOf`, "The
lease"): the write fails with 1205, which a host answers with `503 busy`, the
renew passes, and the host keeps its lease however long the deletion takes.
A write of another chat waits at most about that bound. A turn that failed
so goes on by itself after the deletion when its chat is still there
(`docs/host.md`, section 2, "A loop that stopped"). A chat of 50,000 messages
(about 260,000 rows) went in 2 s on this project's machine, in memory; a
server on a disk is slower.

The cases: `src/tenant.test.ts` (every table empty of what goes; every
other row of every table as before; a UUID that is not there, a text that
is no UUID, no variable; a user with those rights only; which writes
wait; the lease kept through a deletion that is longer than its time, and
through a table held by `lock tables` for as long), and the hosted entry's (a chat
and a tenant deleted while the host has the chat loaded, with a turn in
flight and a socket open).

## The lease

One process at a time writes a schema (`docs/design.md`, Q22): the
process that holds the lease. The table `everchat_lease` has one row
(`id` 1, the seed's): `owner`, a random UUID of each start; `epoch`, one
more at each take; `until`, the end of the holding, in ms of the
database's clock. The row also holds the stage's name ("The stage"), which
no statement of the lease reads or writes. `NOW` is `cast(unix_timestamp(sysdate(3)) * 1000 as
signed)`: no clock of a machine decides. `sysdate`, not `now`: MariaDB
fixes `now()` at the statement's start, so a take or a renew that waited
for a write's lock would compare and set `until` with the time before its
wait: a take that waited longer than its time would take a lease already
ended, and a renew that waited past `until` would bring back a lease that
had ended (`docs/notes.md`). The statements (`src/lease.ts`, its head says
each rule):

- **take**, in one transaction on the lease's own connection: `update
  everchat_lease set owner = ?, epoch = epoch + 1, until = NOW + ? where
  id = 1 and (until <= NOW or owner = ?)`, then the epoch of the row of
  this owner. No row matched: another process holds it (with no row at
  all, `LeaseMissing`: the seed was not run). The take is tried every
  `wait` until it passes; `waiting` (the host's line) runs once, at the
  first that does not. The process gives no request to a route before. A take that
  meets a lock's wait past the server's bound or a deadlock (1205, 1213),
  or a connection lost or not made (`lostConnection`: 2013, a reset, a
  server that restarts), is tried again.
- **renew**, every `renew`: `update everchat_lease set until = NOW + ?
  where id = 1 and owner = ? and epoch = ? and until > NOW`. No row
  matched: the lease is lost (`LeaseLost`, `how` `renew`). A renew that
  fails (a connection's error) is tried again every `wait`, or every
  `renew` when that is shorter, until the time of the last renew that
  passed and `time` after it (the `deadline`, on this machine's clock,
  before the database's `until`): a hiccup of the database shorter than
  the lease's time does not stop the work. The retry's pause is also at
  most half of the time left (50 ms at least), so a renew that failed
  gets more tries before the deadline whenever there is time for one. A
  renew that does not answer is waited for until the deadline. The first
  deadline is the take's sending and `time` after it; a take that waited
  (for a write in flight) may come back after it, with a whole `time` from
  the database: the first renew then comes at once (at the latest halfway
  to the deadline), and one try is made past the deadline before the
  loss, waited for `renew` at most: the database decides. At the deadline the lease is lost
  (`late`), and the renew in flight is stopped (the driver's `KILL
  QUERY`); at any loss or release the renews end, so none runs after it.
- **release**, at the scope's end (after the host unloaded its chats):
  `update everchat_lease set until = NOW where id = 1 and owner = ?`. The
  owner is new at each start, so it names this process's holding. The
  release is registered before the first take: an interruption while a
  take commits, whose answer then never comes, still releases what it
  took. It runs after a loss too: a lease that another took is not this
  owner's, and one that this process lost by its own deadline ends at
  once. The next process takes it at its next try. The fence of this one
  refuses each write from then on (`released`, which is no loss).
- **abandon** (`Lease.abandon`), for a process that must end before its
  drain did (the host's bound): the fence refuses at once (`released`);
  then `stop`, which `checkedStore` gives: each connection of the store's
  pool that is taken now (`Taken`) is ended on the server by `kill
  connection <id>`, from the lease's own connection (the store's user may
  end its own); so a statement that waits there for
  a lock goes, and its transaction's locks with it, the fence's shared
  lock among them; then the release. A statement that waits on the server
  keeps its locks after its process ended, until it gets its lock or the
  server's `innodb_lock_wait_timeout` ends it: `abandon` is what ends it
  first. It needs room for the user's connections ("The config and the
  credentials", `pool`).
- **fence**, the first statement of each write's transaction
  (`beforeWrite`, "The store on MariaDB"): `select owner, epoch, until >
  NOW as live from everchat_lease where id = 1 lock in share mode`. Not
  this owner, not this epoch, or not live: the write rolls back, and
  fails with a `StoreError` (op `lease`) whose cause is the `LeaseLost`
  (`fence`), and the lease is lost. After a loss or a release, the fence
  fails at once, with no statement.

Why a shared lock: a plain select reads the transaction's snapshot, which
can be older than a take. The locking read sees the last committed row,
and holds it to the write's commit. So a take, an update (an exclusive
lock), waits for each write in flight, and each write that begins after
the take reads the new epoch. Shared locks do not wait for each other, so
the writes of different chats run at the same time. One rule of InnoDB to
know: under READ COMMITTED an update skips a row that a write holds when
the row's last committed version does not match its `where` (a
semi-consistent read). So a take does not wait while the lease is live by
its committed `until`; it waits for the writes in flight once the lease
has ended.

Every write of the store goes through `beforeWrite`, so every write is
fenced: each member of `Store` (`writer`: a commit, a turn's start and
end, the calls, the approvals, the wake-ups, the draft, the diagnostics'
add and drop), the end of a launch (the scope's finalizer), the launch of
`open` (with null, so a launch not ended is closed as a crash only by the
holder) and `Chats.make` (with null). `src/writes.test.ts` pins every
write statement, the lease's three among them.

`lost` fails with `LeaseLost` at the loss, and never ends before (and not
at a release). The hosted entry (`@everchat/host`) races its serving
against it: it stops admitting work, ends the turns in flight, unloads,
and exits with code 1.

The guard of before (one connection's `get_lock` for each schema) is
gone: the lease is the fence, and a guard would refuse to start the new
process of a rolling deploy, which must wait for the lease instead.

**A long lock.** The sessions of the store's pool set
`innodb_lock_wait_timeout` to `lockOf(time)`, a tenth of the lease's time in
whole seconds, 1 at least (3 s for 30 s): a write that waits longer for a
lock fails with 1205, is rolled back, and gives the fence's shared lock back.
`lock_wait_timeout` has the same value, for the lock of a table (`lock
tables`, or an `alter table` that holds it): the server's own is a day, and
it fails with 1205 too.
Without it, one write that waits (into a chat that an administrator deletes)
holds back the renew, and the renew holds back every later fence, until the
lease is lost. The bound is that of one statement's wait, so a lease of a few
seconds (a test's) has less room. The lease's own connection has no such
bound: a renew that waits keeps its place behind the write. So a change of
the table `everchat_lease` itself that holds it past the lease's time ends the
host.

What the lease does not do: it does not take back a request that a turn
sent to a vendor before the loss. A holder that stopped inside a write
(a pause, a frozen machine) keeps the fence's shared lock, and a take
waits for it, until the server ends its idle transaction: the store's
sessions set `idle_transaction_timeout` to `idleOf(time)`, half of the
lease's time (15 s for 30 s), so a take waits at most that long after the
holder's last statement ("The store's client"). A statement that waits for
a lock on the server keeps its transaction's locks after its process
ended (the server sees the end only when it answers), until it gets the
lock or the server's `innodb_lock_wait_timeout` ends it; a process that
ends at its bound runs `abandon` first, and one killed (SIGKILL) cannot.

The local build (SQLite) has no lease: its file has no table
`everchat_lease` (the description's `hosted`), its dialect has no
`beforeWrite`, and so its writes have no fence. One process writes a
file: SQLite's own lock and the probe of the pid of a launch
(`ownerLive`) keep it so.

The cases: `src/lease.test.ts`. With no server, by a fake of the
statements and the test's clock: the take waits and tells its line once;
a take that loses its connection is tried again; a take interrupted in
its commit still releases; a take that came back after its first
deadline renews at once and keeps the lease; a hiccup is kept, also with
a `wait` longer than the lease's time, and with the time 1 s, renew and
wait 0.5 s; `abandon` (the fence, `stop`, the release); the deadline loses it (`late`) and the fence then
sends no statement; a renew that hangs, stopped at the loss; a renew of
no row (`renew`); the release at the scope's end. On a server: the
statements and their epochs; a take that waits for a write longer than
its time takes a live lease, and a renew that waits past `until` changes
no row (`sysdate`); a holder idle inside a write ended by the session's
bound, and a take that then passes; a write refused after another's take
(`StoreError lease`, nothing written); a take that waits for a write in
flight; two chats written at the same time; a holding of another owner
refused. End to end, with two host processes,
`packages/host/tests/hosted.test.ts` ("The hosted entry, end to end").

## The rights

`schema/mariadb-admin/grants.sql` is the administrator's grants to the one
user `everchat`, each table by its name, on the schema that the client
names (no `on <schema>.*`: the user reads, writes, makes, alters and drops
no table that is not EverChat's). From `docs/schema.html`, section 1:

| Tables | Rights |
| --- | --- |
| `everchat_tenant`, `everchat_pick`, `everchat_head`, `everchat_turn_item`, `everchat_msg`, `everchat_image`, `everchat_msg_image`, `everchat_node`, `everchat_usage`, `everchat_event` | `select, insert` |
| `everchat_kind` | `select` (the seed fills it) |
| `everchat_lease` | `select, update (owner, epoch, until)` (the seed makes its one row) |
| `everchat_log` | `select, insert, delete` (the old diagnostics at a launch) |
| `everchat_chat` | `select, insert, update (pick, goal, draft, taken, seq, wakeups, updated)` |
| `everchat_launch` | `select, insert, update (ended, why)` |
| `everchat_turn` | `select, insert, update (status, ended, why)` |
| `everchat_call` | `select, insert, update (status, output, size, shown, pgid, ended)` |
| `everchat_view` | `select, insert, update (parts, batch, updated)` |
| `everchat_approval` | `select, insert, update (status, who, answer, answered, output, ended, msg, updated)` |
| `everchat_wake` | `select, insert, update (due, slot, pending, missed, fired, last_turn, settled, failed, stopped, why, stop_call, updated)` |

So no update of the log and of the other tables that refuse one, no update
of a row's chat, key or tenant (by any name, `_rowid` too), no delete of a
parent of a cascade (a tenant, a chat, a launch, a head, a turn, a call, an
image) and no `replace` (it needs delete). The start's check needs
`select` only.

`tests/server.ts` makes the user (`'everchat'@'%'`) on each private server,
`tests/schema.ts` and the harness run the grants on each schema, and the
store's tests (the contract, `src/mariadb.test.ts`, `src/lease.test.ts`,
the comparison, and the hosted entry's `packages/host/tests/hosted.test.ts`)
run as that user. `src/grants.test.ts`
proves what passes (the check, a read and an insert of each table, each
column's update, the old diagnostics' delete) and what is refused, each
with the server's number: an update of each table that refuses one (1142),
of a column that does not change (1143), a delete of each table but the
log of diagnostics (1142), a `replace`, an insert of a kind or of the lease's row, an update of the lease's `id` or `stage`, a read and an
update of a table of the product in the same schema (and `show tables`
does not list it), and a table made, altered, dropped or truncated. With
no server, it ties the file to the description (`@everchat/core/tables`):
each update right names the columns that change (`changing`). That
field and `deletes` say what the database lets pass, a cascade's deletes
too, and drive SQLite's triggers; the rights are narrower, and are not
made from them.

`src/writes.test.ts` pins the store's writes. It lists each write
statement of the store's SQL (`@everchat/sqlite/sql`, `@everchat/sqlite/bun`,
`src/mariadb.ts` and `src/lease.ts`) as its literal text, with its table and the columns
that it writes, and fails when a write is added, removed or changed. No
SQL is parsed: with its comments of SQL taken out (`/* ... */`, `-- `;
not MariaDB's `/*! ... */`, which the server runs), a unit of a source is
a write when it holds a verb of one (`insert`, `update`, `delete`,
`replace`, `truncate`, `merge`, `upsert`) with no letter, digit or `_`
after it. The finder cannot tell a verb of SQL from one of JavaScript,
and errs toward a write: a unit that is none (a method, a text) is pinned
as `none`, with why. Each pin is checked against its own text, the
description and the grants: an update or an upsert sets exactly its pin's
columns (each `<column> =` from its `set` to its `where`), each one that
changes, where the user may update; an insert writes exactly its pin's
columns (the keys of its `sql.insert({ ... })`, with no spread), every
column that a row needs among them, where the user may insert; a delete
only from a table whose rows are deleted, where the user may delete, and
the one delete right, the log's, is the one table that the pins delete
from. A new write is a change of the list, which a reviewer reads as code
(ec-11.6, ec-11.9).

## The hosted entry, end to end

`packages/host/tests/hosted.test.ts` runs the hosted entry
(`packages/host/src/main.ts`) as a process, by its path, on a private
server, as the store's user, with a fake vendor on this machine, over HTTP
(the host's `AGENTS.md` says its cases):

- two tenants, a keyed send into each, a restart and the replay, each
  chat's events and its own reply, and no read across tenants;
- two processes: a second waits for the lease and serves no route while
  the first serves; after the first is killed (SIGKILL) the second takes
  it, and closes the dead launch as a crash;
- a host paused (SIGSTOP) past its lease with a turn in flight: a second
  takes it and writes; the first resumes, writes nothing more, and exits
  with code 1;
- a take waits for a write in flight; the writes of two chats run at the
  same time under one lease;
- a turn in flight at a SIGTERM and at a SIGKILL: the second host goes on
  with it at its start, and gives its one reply with no new send;
- the hand-over at SIGTERM: the second serves within 2 s of the signal;
  a drain that waits on the store ends at its bound (the lease's time):
  the first ends its statement on the server and releases the lease, and
  the second takes it while the chat's row is still held; a SIGTERM in
  the bind starts the bound at once, and the lease is never taken;
- a host stopped inside a write: the server ends its idle transaction,
  and the second takes the lease while the first is still stopped;
- the lease lost (root gives it to another owner, and in the start): the
  first host exits with code 1 and the line of `LeaseLost`;
- another stage in the database, or none: code 1 and one line, with no
  take of the lease;
- a chat and a tenant deleted by the administrator while the host serves
  them;
- the health of a host that waits, serves and ends;
- the instructions of the config in the vendor's requests;
- the database away while the host serves: `503 busy`, then it goes on;
- each fault of a store that a host cannot use at its start, over TCP with
  TLS and by a socket: its own line (`connectFault`);
- over TCP with verified TLS, on the server's own port: a turn, as a user
  made with `require ssl`;
- the server restarted under a host that serves, with turns in flight;
- a port that is taken: code 1, and a line with no host.

It runs in the MariaDB tier (`mariadb_more` of the `justfile`), on the
servers of the depth. `just land` runs it with that tier, and alone
(`just alone`) for a change that reaches `packages/host` and not the tier
(the entry, its stack, the server).

## The start's check

The server build never changes the schema: an administrator applies the
files. What keeps a build from work on a schema that is not its own is
`check(texts)` (`src/check.ts`), which `checkedStore` runs first, before the check of the stage and the
lease: an effect that needs `effect`'s `SqlClient`, ends with nothing when
the schema that the client's connection uses is the files', and fails with
`WrongSchema` when it is not. Another failure of a statement is the
driver's `SqlError`, passed on.

- **The binary log.** The store's session runs at READ COMMITTED ("The
  store's client"), under which InnoDB refuses a write that a binary log
  by statements would have to hold. So a server whose binary log is on
  (`@@global.log_bin`) and whose `@@global.binlog_format` (a new
  connection's value; the check reads both first) is STATEMENT is one
  difference, `StatementBinlog`; ROW and MIXED pass, and so does any format
  with the binary log off.
- **The texts.** The caller gives the text of each table's file by the
  table's name; the module reads no file and imports none. A name of
  `TABLES` with no text, and a text of a name that is not in `TABLES`, are
  each a difference: the build that calls the check is wrong.
- **What it reads.** First `show full tables`, the kinds of the schema's
  objects, of which it keeps the names that start with `everchat_` (compared
  in the code: `_` is a wildcard of `like`); then `show create table` of
  each name of `TABLES` that is not there as something other than a table;
  then `select id, name from everchat_kind order by id limit 257`, whenever
  that table is there as a table and the server's text of it has a column
  `id` and a column `name`, also when the text is not the file's: the lines'
  differences and the rows' are then both in the error. A row's id and name
  are texts in a difference, of any column's type (a number by its digits,
  bytes as `0x` and hex digits), compared whole, no row lost, and cut at 64
  characters with `…`; 257 rows, more than a `tinyint` id can number, are
  one difference, and no row is compared. With one of the two
  columns not there, the rows are not read, and the lines name why. Nothing
  of `information_schema`, whose answer depends on the version and on the
  grant. It writes nothing, and needs `SELECT` alone: a user with `SELECT`
  and no other right gets the same answer as root.
- **A name of the list that is not a table.** A view, a sequence or another
  kind of object at a name of `TABLES` is one difference, `NotATable`, which
  says what stands there by a word of the code's list (a view, a sequence,
  something else), and no text of it goes into the error: a view's text
  names its definer, a user and a host. The check sends no `show create
  table` for such a name, and its comparison takes as no table's text one
  whose first line is not that name's `CREATE TABLE` line, or whose options
  mark a sequence (`SEQUENCE=`, outside a quoted text): a sequence's text
  starts as a table's.
- **The session.** The server's text depends on `sql_mode` and
  `sql_quote_show_create`. The check runs each statement on one connection
  of the pool, reads the two values, sets `sql_mode = 'STRICT_ALL_TABLES'`
  and `sql_quote_show_create = 1`, and sets the two back to what they were
  at its end, on a failure and on an interruption too.
- **The comparison.** The file's text less its last `;` and newline,
  against the server's less ` AUTO_INCREMENT=<n>` (added once a table has
  rows). When they differ, each text is cut into lines, each keyed by its
  first word: a column by its name, the primary key, a key by its name, a
  reference and a check by their names, and the last line (the options).
  No parser of SQL.
- **What a difference names.** A table that is missing or on which the user
  has no right (errors 1146 and 1142: one word for both); a line of the
  file that the server lacks, a line of the server that the file lacks, a
  line of both with another text, or a line at another place (the order of
  the columns and of the keys is part of the schema), each with its table,
  what the line is, its name, its number in the file where the file has it,
  and the two texts; a table or a view of the prefix that is not in
  `TABLES`; a row of `everchat_kind` that is missing, has another name or
  is one more than `KINDS` (`@everchat/core/store`), with the id and the
  two names. Two texts that differ only in a line's indent or comma are one
  difference of the whole text. So a schema of the mark 9 and before, whose
  ids are `binary(16)`, is refused with one difference for each of the
  three ids (`everchat_tenant.id`, `everchat_chat.tenant`,
  `everchat_chat.uuid`), and one for each check that it lacks or has more
  (`src/check.test.ts`, "the ids made binary(16)").
- **All at once.** The error holds every difference: the binary log's
  first, then in the order of `TABLES`, then the tables of the prefix,
  then the rows of the kinds, then the caller's texts; its message has one line for each. It holds lines of
  the files and of the server's texts of those tables, names, and a kind's
  id and name: no other text of a row, no value of the session, no user and
  no host.
- **What it does not see.** A table on which the user has no right shows as
  missing, and is not in `show full tables`. A table or a view of another
  prefix is not read: a hosted deployment may share the schema with the
  tables of the product. The prefix is compared as it is written, so a table
  of the prefix in another case of letters (`EVERCHAT_X`, on a server that
  keeps the case of names) is not read either. A view of the prefix is a
  difference: MariaDB has none in the first version. A trigger on a listed
  table is not seen: `show create table` and `show full tables` do not show
  it (a review's probe made a `before insert` trigger on `everchat_kind`,
  and the check found no difference, on both versions); the store's user has
  no right to make one, and the files hold none. A table's `AUTO_INCREMENT=`
  option is not compared, by design: rows move it. It reads no seed: the
  rows are `KINDS`.

## The contract on MariaDB

The store's contract (`packages/sqlite/AGENTS.md`, "The contract's
suites") runs on the store on MariaDB from the same text as on SQLite:
`src/store.test.ts` runs `storeCases1`, `storeCases2` and `readsCases`, in
that order, and `src/tenant.test.ts` runs `tenantCases`, each with the
harness of `tests/harness.ts`, on each server that `EVERCHAT_MARIADB`
names (10.11 at the depth `full`, 10.11 and 11.8 at `deep`): one server
for each version for a file, started in a `describe`'s
`beforeAll` and stopped in its `afterAll`, the versions one after the
other.

- **The harness.** A place is a schema's name, random, of the test (`t_`
  and 16 hexadecimal digits). `newFile()` only gives the name; the schema
  is made at the place's first use by another member: each table's file in
  the order of `TABLES`, then the seed. `withStore(place, effect, opts)`:
  the place's one tenant and one chat, made by its first launch as SQLite's
  local layers make them (`Chats.make` with a fixed tenant, a new UUID and
  `opts.pick`), then `Chats.store` with `opts.launch`, in one scope;
  `withChats` gives `Chats` over the place; `withReads` gives `Chats.reads`
  of the place's one chat. `alive` is not read: the store on MariaDB has
  no probe of a pid, and its lease is `HELD`. The store's layers connect
  as the store's user (`everchat`), with the rights of
  `schema/mariadb-admin/grants.sql`, which the making of each place runs.
  `rows` and `write` are plain SQL in the place as the
  server's root, a blob back as a `Uint8Array` and a DECIMAL (a `sum`) as a
  number; `copy(from)` is a new schema from the files with every row of
  `from`, ids too, each table's rows in the order of `TABLES` with the
  check of references on. `has.version` is false.
- **The cost.** No client process for each call. For each server the
  harness keeps one connection of the driver as root, with the store's
  session (`SESSION`), for `rows`, `write`, `copy` and the making of a
  schema, its calls one after another; each `withStore`, `withChats` and
  `withReads` builds a store's layer (its pool) for the place, closed when
  the call ends.
- **The server's storage.** The harness sets nothing on its server: the
  start gives it `STORAGE` ("The servers of the checks").
  `innodb_flush_log_at_trx_commit = 0` was first measured as the harness's
  `set global`, on both versions (two rounds at a load average of about
  30, on a disk): an append of the store in 1.2 to 2.5 ms in place of 3.2
  to 4.2 ms. `innodb_file_per_table = 0` gained time then, on a disk, and
  is no longer set: it changes an answer ("The servers of the checks").
- **Two versions, one harness.** The suites keep their harness in a
  module's variable (`store1.ts`'s helpers read the one that `storeCases1`
  set; `tenant.ts` keeps its databases in `alone` and `both`), so a test
  file gives them one `Harness` for every server. Each call goes to the
  server of its place; `newFile()` names a place on the server that the
  running `describe`'s `beforeAll` opened (`open`), and its `afterAll`
  closes that connection (`close`) before the server stops. Each version's
  `describe` registers the suites once, and its name holds the version.
- **Every case runs.** No case of a suite is skipped, cut or made weaker
  for MariaDB, but the one that `h.has.version` skips (the reads'
  `version`). The names that `bun test` runs for each file on one version
  are the names of the suites on SQLite (the JUnit report of
  `packages/sqlite/src/store.test.ts` and `tenant.test.ts`, less the cases
  that stay SQLite's), and in `src/tenant.test.ts` MariaDB's own: the
  shape (`information_schema` of a fresh schema gives the suite's `shape`)
  and the administrator's deletions on the database of two tenants ("The
  deletion of a chat or a tenant").
- **The suites, for both databases.** A suite's SQL names a word that
  MariaDB reserves by a qualified name (`w.call`, with the table's alias:
  `call` is reserved), as the shared store's statements do. A failure that
  a suite compares between two databases, when its cause is the database's
  error (a `SqlError`), holds its class only (the error's `_tag` and `op`,
  and the reason's `_tag`) and no text of the driver: MariaDB's text of a
  duplicate key holds the key's values, the chat's row number among them.
- **What is not proved here.** The rights themselves ("The rights": their
  own cases). The lease is held, by the harness: two processes on one chat
  are not refused here, so the suites' live launches of other chats prove
  only that a store does not touch them.

## Its check

The scoped check of the package (the root `AGENTS.md`, "Checks"):
`just scoped packages/mariadb/src/check.test.ts
packages/mariadb/src/client.test.ts packages/mariadb/src/compare.test.ts
packages/mariadb/src/config.test.ts packages/mariadb/src/grants.test.ts
packages/mariadb/src/lease.test.ts
packages/mariadb/src/mariadb.test.ts packages/mariadb/src/session.test.ts
packages/mariadb/src/stage.test.ts
packages/mariadb/src/store.test.ts packages/mariadb/src/tables.test.ts
packages/mariadb/src/tenant.test.ts packages/mariadb/tests/server.test.ts
packages/host/tests/hosted.test.ts`,
where the cases on a server skip. `src/compare.test.ts` is the comparison
of the two stores.
The cases of the store (`src/mariadb.test.ts`) are all on a server: one of
each version for the file, a schema of the files for each case; the case
of the lock's wait sets `innodb_lock_wait_timeout = 1` globally before
its layer is built, and sets it back after it. The cases of the store's client
(`src/session.test.ts`) are all on a server: one of each version for the
file, with `innodb_lock_wait_timeout = 1` set globally before a layer is
built. The cases of the contract (`src/store.test.ts`,
`src/tenant.test.ts`) are all on a server: one of each version for the
file ("The contract on MariaDB").
`just check` checks the types of its program. `just test-mariadb` runs them
all on the servers of the depth ("The servers of the checks").
