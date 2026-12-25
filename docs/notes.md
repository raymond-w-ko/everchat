# Notes on the tools

This file holds facts about the tools that cost time to find. Each entry
gives the fact, what to do, and the file or command that shows it.

1. A connection that cannot write still makes the files `everchat.db-shm`
   and `everchat.db-wal` next to the database. Do not expect a home to
   stay as it was when only `Reads` or `everchat inspect` opened it. To see
   it: `just sample <home>` (no `-shm` or `-wal` after it), then
   `everchat inspect --port 0` on that home (both files are there).
2. Effect version 4 has no `Layer.mapError` and no `Layer.fail`. Build the
   inner layer inside `Layer.effect` with `Layer.build`, and map its error
   there. See `packages/sqlite/src/sqlite.ts:795` and
   `node_modules/effect/src/Layer.ts`.
3. Bun's types say that an import of an `.html` file is a bundle
   (`declare module "*.html"`, in the file `extensions.d.ts` of the package
   `bun-types`, which `@types/bun` brings). With `type: "text"` the value is
   the file's text, so cast it to `string`. See
   `packages/local/src/inspector.ts:37`. The linker keeps `bun-types` under
   `node_modules/.bun/`, at a path with its version; from the root this
   finds the line, whatever the version:

   ```sh
   grep -n 'declare module "\*.html"' "$(bun -p 'require.resolve("bun-types/extensions.d.ts", { paths: [require.resolve("@types/bun/package.json")] })')"
   ```
4. `happy-dom` has no layout and no content security policy: a size is 0,
   and an inline script runs under a policy of `script-src 'none'`, in a
   `<meta>` or in a header. The tests of the page
   (`packages/local/tests/page.test.ts`) say nothing about how it looks;
   `packages/local/src/inspector.test.ts` checks the policy.
5. `everchat inspect` runs until a signal ends it. A pipeline that reads
   its first line inside `$(...)`, as
   `url=$(everchat inspect --port 0 | head -n 1)`, waits for the inspector
   and does not return. Send the output to a file, and read the file.
6. `pkill -f` and `pgrep -f` match each process whose command line holds
   the pattern, and your own shell is one of them: a `pkill -f` can stop
   the shell that runs it. Put the pattern in a script file, or write it
   as `[i]nspect`, and keep the plain text out of the same command line.
7. MariaDB's InnoDB isolation decides what a read in a transaction sees.
   The server's default is REPEATABLE READ: after an insert fails with
   1062 (another connection committed the same key), a plain select in
   the same transaction still finds no row, and on 11.8 a locking read of
   a row that changed after the transaction's first read fails with 1020
   (`innodb_snapshot_isolation`). The store's session sets READ COMMITTED
   (`packages/mariadb/src/session.ts`, `SESSION`), under which both reads
   see the committed row. A test's own connection as root (`query` of
   `packages/mariadb/tests/server.ts`) keeps the server's default, so a
   probe there does not show the store's behavior. A snapshot of the
   reads (`Reading.snapshot`) sets REPEATABLE READ for its one
   transaction (`snapshotBegin`, `packages/mariadb/src/mariadb.ts`). With
   the binary log on, READ COMMITTED needs `binlog_format` ROW or MIXED:
   the start's check refuses STATEMENT (`packages/mariadb/src/check.ts`). To see it:
   `packages/mariadb/src/session.test.ts`, the case "READ COMMITTED".
8. In `effect`'s `withTransaction`, a failed `ROLLBACK` becomes a defect
   (`Effect.orDie`, `node_modules/effect/src/sql/SqlClient.ts`,
   `makeWithTransaction`), and the body's typed failure is lost. On
   MariaDB this happens when the connection is lost inside a transaction
   (mysql2's error with `fatal`). The store's client then answers no to
   `isTransaction`, so no `ROLLBACK` is sent. To see it:
   `packages/mariadb/src/session.test.ts`, the case of a killed connection.
9. Under READ COMMITTED, an InnoDB update skips a row that another
   transaction holds with a lock when the row's last committed version
   does not match the update's `where` (a semi-consistent read): it does
   not wait. So the lease's take (`... where until <= NOW or owner = ?`)
   does not wait for the writes in flight while the lease is live by its
   committed `until`; it waits for them once the lease has ended. A test
   that wants a take to wait must end the lease first (its time, or
   `until = 0` by root). The tests see a statement that waits in
   `information_schema.processlist`, by its user and its text (`info`),
   with `command` `Query` or `Execute`: in the first runs, a look in
   `information_schema.innodb_trx` found no take that waited (the cause
   was the semi-consistent read above, or the table itself; it was not
   settled), and the processlist was then kept.
   To see it: `packages/mariadb/src/lease.test.ts`, the case "the takeover
   waits", and `packages/host/tests/hosted.test.ts`, `running`.
10. MariaDB fixes `now()` (and `current_timestamp`) at the start of a
   statement: an update that waits for a lock compares and sets with the
   time before its wait. `sysdate()` is read when it is evaluated, which
   for an update that waited is after the wait (a probe on 10.11 and 11.8:
   a take with a time of 300 ms that waited 1.3 s on a shared lock set an
   `until` 298 ms after the read that followed it). The lease's `NOW` is
   `sysdate(3)` (`packages/mariadb/src/lease.ts`). The server's option
   `--sysdate-is-now` makes `sysdate()` the same as `now()`; it is no
   system variable (`select @@sysdate_is_now` fails with 1193), so the
   program cannot read it: a deployment must not set it. `sysdate()` is
   unsafe for a binary log by statements, which the start's check refuses
   already (item 7). To see it: `packages/mariadb/src/lease.test.ts`, the
   cases "a take that waits ... longer than its time" and "a renew that
   waits ... past the lease's until".
11. `idle_write_transaction_timeout` does not end a transaction that has
   only locking reads (`lock in share mode`, `for update`): to the server
   it is no write. `idle_transaction_timeout` ends it (10.11 and 11.8).
   The server ends the connection, and the client's next statement fails
   with the connection lost. And a statement that waits for a lock keeps
   its transaction's locks after its client process ended: the server
   sees the end only when it answers. To see it:
   `packages/mariadb/src/lease.test.ts`, the case "a holder stopped inside
   a write", and `packages/host/tests/hosted.test.ts`, the case "a drain
   at SIGTERM".
12. An InnoDB delete by a cascade (`on delete cascade`) locks the gap before
   the rows that it takes in each child table, at READ COMMITTED as at
   REPEATABLE READ (10.11 and 11.8). So while the deletion of a chat is not
   committed, an insert into the chat with the next lower id waits too, and
   the chat with the next higher id goes on. And a write of the store that
   waits for a lock holds the fence's shared lock on the lease's row, so the
   renew of its own host waits behind it: a wait as long as the lease's time
   costs the host the lease (a probe with a lease of 3 s; the default is
   30 s). To see the first: `packages/mariadb/src/tenant.test.ts`, the case
   "deletechat.sql with its delete done and not yet committed".
13. mysql2 (3.24.6) fixes a pool's config when the pool is made, but its
   option `stream`, when it is a function, is called for each new
   connection with that connection's own config, and the driver reads the
   config's `user` and `password` only later, at the handshake. So the
   function can give each connection the login of now, with one pool. The
   connection of a `KILL QUERY` goes through it too, and its error is
   dropped by `@effect/sql-mysql2`. After a refused login the pool at once
   opens a connection for the next caller in its queue, so a wrong password
   makes a login for each caller unless something holds them back. To see
   it: `packages/mariadb/src/client.ts` (`opened`) and
   `packages/mariadb/src/logins.test.ts`.
14. The client `mariadb` of 11.8 checks the server's certificate also over a
   socket: with a server whose certificate no known authority signed, it
   fails with 2026 ("unable to get local issuer certificate"), where 10.11's
   passes. The tests' helper gives it `--skip-ssl`, over its socket
   (`packages/mariadb/tests/server.ts`).
15. Bun prints the line `Decompression error: ZlibError` on the standard
   error by itself when the body of a `fetch` says `content-encoding: gzip`
   and is none, also when the program catches the error of the read (measured,
   Bun 1.5.0). It is no diagnostic of EverChat's, and the program cannot
   catch it: the call that got the body fails with its own sentence. So a test
   or a host's log may have this line. To see it:

   ```sh
   bun -e 'const s = Bun.serve({ port: 0, fetch: () => new Response("this is no gzip", { headers: { "content-encoding": "gzip" } }) }); await (await fetch(s.url)).text().catch(() => {}); s.stop(true)'
   ```
