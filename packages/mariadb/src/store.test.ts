// The store's contract on MariaDB: the store's cases that SQLite's store
// passes (packages/sqlite/AGENTS.md, "The contract's suites"), from the same
// text: `storeCases1`, `storeCases2` and `readsCases`, in that order, with
// the harness of `../tests/harness.ts`, on each server that
// `EVERCHAT_MARIADB` names (`just test-mariadb` gives 10.11 and 11.8). One
// server for each version, started under the file's temporary directory
// before its cases and stopped after them, the versions one after the
// other; each case makes its schemas from the repository's files. A case
// that reads `Reads.version` skips (the store on MariaDB has none); every
// other case of the suites runs.
//
// With the variable not there (the unit tier, the scoped check), the cases
// skip, and their name says so; set with no path in it, one case fails.

import { afterAll, beforeAll, describe, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { readsCases } from "@everchat/sqlite/contract/reads"
import { storeCases1 } from "@everchat/sqlite/contract/store1"
import { storeCases2 } from "@everchat/sqlite/contract/store2"
import { mariadbHarness } from "../tests/harness.ts"
import { type Server, serverPaths, start, VARIABLE, WAIT_MAX } from "../tests/server.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)

// The hang limit of a start or a stop of a server: no measure of speed.
const SLOW = 4 * WAIT_MAX

// The version that a server's Nix output path names: `...-mariadb-server-10.11.18`.
const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  // `bun test` prints no skipped case's name: the output says it too.
  console.log("packages/mariadb/src/store.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)}): give the servers' paths, separated by spaces, or leave it unset to skip the cases on a server`)
  })
}

// One harness for every server: the suites keep the one that they get.
const { close, harness, open } = mariadbHarness()

for (const server of PATHS) {
  describe(`the store's contract on MariaDB ${versionOf(server)} (${server})`, () => {
    let started: Server | undefined
    beforeAll(async () => {
      started = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
      await open(started)
    }, SLOW)
    afterAll(async () => {
      await close()
      await started?.stop()
    }, SLOW)

    storeCases1(harness)
    storeCases2(harness)
    readsCases(harness)
  })
}
