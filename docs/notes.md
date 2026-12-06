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
