// Tests of the landing check's scope (land.ts): a table of changed paths
// and what they run, on a small tree written out as a literal, shaped as
// today's workspace; then the readers of the tree, on a small workspace in
// a temporary directory; the changed paths, in a git repository in a
// temporary directory; and the arguments.

import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { baseOf, changes, members, read, scope, type Source, type Tree } from "./land.ts"

const member = (dir: string, dependencies: Array<string>, devDependencies: Array<string>, exports: Record<string, string>) => ({
  name: "@everchat/" + dir,
  dir,
  dependencies: dependencies.map((one) => "@everchat/" + one),
  devDependencies: devDependencies.map((one) => "@everchat/" + one),
  exports: Object.fromEntries(Object.entries(exports).map(([entry, file]) => [entry, "packages/" + dir + "/" + file]))
})

// The packages of today's workspace, with their `workspace:*` dependencies,
// and a few of their entries; and mcp, with a test's file that imports a
// development package, so that a reach passes through it.
const MEMBERS = [
  member("codemode", ["core"], ["sqlite"], { "./thread": "src/thread.ts" }),
  member("core", [], ["local", "sqlite"], { "./memory": "src/memory.ts", "./store": "src/store.ts" }),
  member("local", ["codemode", "core", "mcp", "openai", "server", "sqlite", "wakeups"], [], { "./shell": "src/shell.ts", "./testing": "tests/help.ts" }),
  member("mariadb", ["core", "sqlite"], [], { "./store": "src/mariadb.ts", "./testing": "tests/server.ts" }),
  member("mcp", ["core"], ["openai"], { ".": "src/client.ts", "./testing": "tests/help.ts" }),
  member("openai", ["core"], [], { ".": "src/openai.ts" }),
  member("server", ["core"], ["local", "mcp", "sqlite"], { ".": "src/index.ts" }),
  member("sqlite", ["core"], [], { "./bun": "src/sqlite.ts", "./testing": "tests/help.ts" }),
  member("wakeups", ["core"], ["local", "sqlite"], { "./time": "src/time.ts" })
]

// The files and their imports.
const FILES: ReadonlyArray<Source> = Object.entries({
  "packages/codemode/src/thread.ts": ["@everchat/core/memory"],
  "packages/codemode/src/thread.test.ts": ["./thread.ts", "@everchat/sqlite/bun", "bun:test"],
  "packages/codemode/src/plain.test.ts": ["./thread.ts"],
  "packages/core/src/memory.ts": ["./store.ts", "effect"],
  "packages/core/src/store.ts": ["effect"],
  "packages/core/src/memory.test.ts": ["./memory.ts", "@everchat/local/testing"],
  "packages/core/src/pace.test.ts": ["./memory.ts", "node:path"],
  "packages/core/src/shell.test.ts": ["@everchat/local/shell"],
  "packages/local/src/shell.ts": ["@everchat/openai", "@everchat/core/memory", "@everchat/mcp"],
  "packages/local/src/inspector.ts": ["./inspector.html"],
  "packages/local/tests/help.ts": ["@everchat/sqlite/testing", "../src/shell.ts"],
  "packages/local/tests/main.test.ts": ["./help.ts"],
  "packages/mariadb/src/mariadb.ts": ["@everchat/core/store", "@everchat/sqlite/bun"],
  "packages/mariadb/src/mariadb.test.ts": ["./mariadb.ts", "../tests/server.ts"],
  "packages/mariadb/tests/server.ts": [],
  "packages/mcp/src/client.ts": ["@everchat/core/memory"],
  "packages/mcp/src/client.test.ts": ["./client.ts"],
  "packages/mcp/tests/help.ts": ["@everchat/openai"],
  "packages/mcp/src/help.test.ts": ["../tests/help.ts"],
  "packages/openai/src/openai.ts": ["@everchat/core/memory"],
  "packages/openai/src/openai.test.ts": ["./openai.ts"],
  "packages/server/src/index.ts": ["@everchat/core/memory"],
  "packages/server/src/host.test.ts": ["./index.ts", "../tests/fixture.ts"],
  "packages/server/tests/fixture.ts": ["@everchat/local/testing"],
  "packages/server/src/token.test.ts": ["./index.ts"],
  "packages/server/src/store.test.ts": ["@everchat/sqlite/bun"],
  "packages/server/src/mcp.test.ts": ["@everchat/mcp/testing"],
  "packages/sqlite/src/sqlite.ts": ["@everchat/core/store"],
  "packages/sqlite/src/sqlite.test.ts": ["./sqlite.ts"],
  "packages/sqlite/tests/help.ts": ["../src/sqlite.ts"],
  "packages/wakeups/src/time.ts": ["@everchat/core/memory"],
  "packages/wakeups/src/time.test.ts": ["./time.ts"],
  "packages/wakeups/src/firer.test.ts": ["@everchat/local/testing"],
  "tools/graph.ts": [],
  "tools/graph.test.ts": ["./graph.ts"],
  // A file that the planner cannot follow, which no test imports: it
  // changes nothing.
  "tools/golden.ts": ["../ref/src/memory.ts"],
  "tools/scratch.test.ts": ["@everchat/mariadb/testing"]
}).map(([file, imports]) => ({ file, imports }))

const TREE: Tree = { members: MEMBERS, files: FILES }

// The tree with `files` in place of those of the same path, or beside them.
const withFiles = (files: Record<string, ReadonlyArray<string> | null>): Tree => ({
  members: MEMBERS,
  files: [...FILES.filter((one) => !(one.file in files)), ...Object.entries(files).map(([file, imports]) => ({ file, imports }))]
})

const ALL = ["packages/codemode/", "packages/core/", "packages/local/", "packages/mariadb/", "packages/mcp/", "packages/openai/", "packages/server/", "packages/sqlite/", "packages/wakeups/", "./tools/scratch.test.ts"]
// The test files that import local, or its exported test's file, directly
// or through their package's files.
const OF_LOCAL = ["./packages/core/src/memory.test.ts", "./packages/core/src/shell.test.ts", "./packages/server/src/host.test.ts", "./packages/wakeups/src/firer.test.ts"]
const LOCAL_LINE = "test files of core 2, server 1, wakeups 1"

interface Row {
  readonly name: string
  readonly tree?: Tree
  readonly paths: ReadonlyArray<string>
  readonly line: string
  readonly steps: ReadonlyArray<ReadonlyArray<string>>
}

const TABLE: ReadonlyArray<Row> = [
  // No change, and docs only: the types alone.
  { name: "no change", paths: [], line: "land: check only: no change", steps: [["check"]] },
  {
    name: "docs only",
    paths: [".everturn/instructions.md", "AGENTS.md", "LICENSE", "README.md", "docs/design.md", "docs/notes.md", "packages/core/AGENTS.md", "ref/README.md", "tools/notes.md"],
    line: "land: check only: docs only",
    steps: [["check"]]
  },
  { name: "a doc with a space", paths: ["docs/a b.md"], line: "land: check only: docs only", steps: [["check"]] },
  // A leaf: no package imports mariadb; a test of tools/ imports its
  // exported test's file.
  {
    name: "a leaf package, with the MariaDB tier",
    paths: ["packages/mariadb/src/mariadb.ts"],
    line: "land: check, test (changed mariadb; test files of tools 1), test-mariadb (packages/mariadb/src/mariadb.ts)",
    steps: [["check"], ["test", "packages/mariadb/", "./tools/scratch.test.ts"], ["test-mariadb"]]
  },
  // openai reaches local whole; then only the test files that import local,
  // or that reach a test's file of mcp that imports openai.
  {
    name: "a package that local imports: the test files that import it",
    paths: ["packages/openai/src/openai.ts"],
    line: "land: check, test (changed openai; importers local; test files of core 2, mcp 1, server 2, wakeups 1), test-build (local whole)",
    steps: [
      ["check"],
      ["test", "packages/local/", "packages/openai/", "./packages/core/src/memory.test.ts", "./packages/core/src/shell.test.ts", "./packages/mcp/src/help.test.ts", "./packages/server/src/host.test.ts", "./packages/server/src/mcp.test.ts", "./packages/wakeups/src/firer.test.ts"],
      ["test-build"]
    ]
  },
  {
    name: "a path with a space",
    paths: ["packages/mcp/src/a b.ts"],
    line: "land: check, test (changed mcp; importers local; test files of core 2, server 2, wakeups 1), test-build (local whole)",
    steps: [["check"], ["test", "packages/local/", "packages/mcp/", "./packages/core/src/memory.test.ts", "./packages/core/src/shell.test.ts", "./packages/server/src/host.test.ts", "./packages/server/src/mcp.test.ts", "./packages/wakeups/src/firer.test.ts"], ["test-build"]]
  },
  {
    name: "local: the test files that import it, through a helper too",
    paths: ["packages/local/src/shell.ts"],
    line: "land: check, test (changed local; " + LOCAL_LINE + "), test-build (local whole)",
    steps: [["check"], ["test", "packages/local/", ...OF_LOCAL], ["test-build"]]
  },
  {
    name: "a package's .md that is not its AGENTS.md: a test may read it",
    paths: ["packages/codemode/src/pi/LICENSE.md"],
    line: "land: check, test (changed codemode; importers local; " + LOCAL_LINE + "), test-build (local whole)",
    steps: [["check"], ["test", "packages/codemode/", "packages/local/", ...OF_LOCAL], ["test-build"]]
  },
  {
    name: "a package's manifest is a change of the package",
    paths: ["packages/wakeups/package.json", "docs/design.md"],
    line: "land: check, test (changed wakeups; importers local; test files of core 2, server 1), test-build (local whole)",
    steps: [["check"], ["test", "packages/local/", "packages/wakeups/", "./packages/core/src/memory.test.ts", "./packages/core/src/shell.test.ts", "./packages/server/src/host.test.ts"], ["test-build"]]
  },
  {
    name: "the core: every package",
    paths: ["packages/core/src/memory.ts"],
    line: "land: check, test (changed core; importers codemode local mariadb mcp openai server sqlite wakeups; test files of tools 1), test-build (local whole)",
    steps: [["check"], ["test", ...ALL], ["test-build"]]
  },
  {
    name: "the core's store: every package, and the MariaDB tier",
    paths: ["packages/core/src/store.ts"],
    line: "land: check, test (changed core; importers codemode local mariadb mcp openai server sqlite wakeups; test files of tools 1), test-build (local whole), test-mariadb (packages/core/src/store.ts)",
    steps: [["check"], ["test", ...ALL], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "the core's manifest is a change of the store: it may move the entry ./store",
    paths: ["packages/core/package.json"],
    line: "land: check, test (changed core; importers codemode local mariadb mcp openai server sqlite wakeups; test files of tools 1), test-build (local whole), test-mariadb (packages/core/package.json)",
    steps: [["check"], ["test", ...ALL], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "with no entry ./store, each path of the core is the store's",
    tree: { members: MEMBERS.map((one) => (one.dir === "core" ? { ...one, exports: { "./memory": "packages/core/src/memory.ts" } } : one)), files: FILES },
    paths: ["packages/core/src/memory.ts"],
    line: "land: check, test (changed core; importers codemode local mariadb mcp openai server sqlite wakeups; test files of tools 1), test-build (local whole), test-mariadb (packages/core/src/memory.ts)",
    steps: [["check"], ["test", ...ALL], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "sqlite: its importers whole, the test files that import it or local",
    paths: ["packages/sqlite/src/sqlite.ts"],
    line: "land: check, test (changed sqlite; importers local mariadb; test files of codemode 1, core 2, server 2, tools 1, wakeups 1), test-build (local whole), test-mariadb (packages/sqlite/src/sqlite.ts)",
    steps: [
      ["check"],
      ["test", "packages/local/", "packages/mariadb/", "packages/sqlite/", "./packages/codemode/src/thread.test.ts", "./packages/core/src/memory.test.ts", "./packages/core/src/shell.test.ts", "./packages/server/src/host.test.ts", "./packages/server/src/store.test.ts", "./packages/wakeups/src/firer.test.ts", "./tools/scratch.test.ts"],
      ["test-build"],
      ["test-mariadb"]
    ]
  },
  {
    name: "the schema: mariadb, and the MariaDB tier",
    paths: ["schema/mariadb-admin/seed.sql", "schema/mariadb/everchat/msg.sql"],
    line: "land: check, test (changed mariadb; test files of tools 1), test-mariadb (schema/mariadb-admin/seed.sql and 1 more)",
    steps: [["check"], ["test", "packages/mariadb/", "./tools/scratch.test.ts"], ["test-mariadb"]]
  },
  {
    name: "the schema's page: the tests that read it, and no importer",
    paths: ["docs/schema.html"],
    line: "land: check, test (tests that read docs/schema.html: mariadb sqlite)",
    steps: [["check"], ["test", "packages/mariadb/", "packages/sqlite/"]]
  },
  // Fail safe: a test file that the planner cannot follow runs all the
  // tests of its package, when the package names a reached one.
  {
    name: "a test file that cannot be read",
    tree: withFiles({ "packages/server/src/broken.test.ts": null }),
    paths: ["packages/openai/src/openai.ts"],
    line: "land: check, test (changed openai; importers local; test files of core 2, mcp 1, wakeups 1; all tests, imports not followed: server), test-build (local whole)",
    steps: [["check"], ["test", "packages/local/", "packages/openai/", "packages/server/", "./packages/core/src/memory.test.ts", "./packages/core/src/shell.test.ts", "./packages/mcp/src/help.test.ts", "./packages/wakeups/src/firer.test.ts"], ["test-build"]]
  },
  {
    name: "a helper of the tests whose import names no file",
    tree: withFiles({ "packages/server/tests/odd.ts": ["./missing"], "packages/server/src/odd.test.ts": ["../tests/odd.ts"] }),
    paths: ["packages/local/src/shell.ts"],
    line: "land: check, test (changed local; test files of core 2, wakeups 1; all tests, imports not followed: server), test-build (local whole)",
    steps: [["check"], ["test", "packages/local/", "packages/server/", "./packages/core/src/memory.test.ts", "./packages/core/src/shell.test.ts", "./packages/wakeups/src/firer.test.ts"], ["test-build"]]
  },
  {
    name: "an import of an entry that the exports lack",
    tree: withFiles({ "packages/core/src/odd.test.ts": ["@everchat/local/nothing"] }),
    paths: ["packages/local/src/shell.ts"],
    line: "land: check, test (changed local; test files of server 1, wakeups 1; all tests, imports not followed: core), test-build (local whole)",
    steps: [["check"], ["test", "packages/core/", "packages/local/", "./packages/server/src/host.test.ts", "./packages/wakeups/src/firer.test.ts"], ["test-build"]]
  },
  {
    name: "a test file that cannot be read, in a package that names nothing reached",
    tree: withFiles({ "packages/openai/src/broken.test.ts": null }),
    paths: ["packages/mariadb/src/mariadb.ts"],
    line: "land: check, test (changed mariadb; test files of tools 1), test-mariadb (packages/mariadb/src/mariadb.ts)",
    steps: [["check"], ["test", "packages/mariadb/", "./tools/scratch.test.ts"], ["test-mariadb"]]
  },
  {
    name: "a test file whose path holds a space: all the tests of its package",
    tree: withFiles({ "packages/wakeups/src/a b.test.ts": ["@everchat/local/testing"] }),
    paths: ["packages/local/src/shell.ts"],
    line: "land: check, test (changed local; test files of core 2, server 1; all tests, a test file's path with a space or a sign: wakeups), test-build (local whole)",
    steps: [["check"], ["test", "packages/local/", "packages/wakeups/", "./packages/core/src/memory.test.ts", "./packages/core/src/shell.test.ts", "./packages/server/src/host.test.ts"], ["test-build"]]
  },
  // The fallbacks: `just full`, and nothing else.
  { name: "bun.lock", paths: ["bun.lock", "packages/core/src/memory.ts"], line: "land: full: bun.lock changed", steps: [["full"]] },
  { name: "the root manifest", paths: ["package.json"], line: "land: full: package.json changed", steps: [["full"]] },
  { name: "bunfig.toml", paths: ["bunfig.toml"], line: "land: full: bunfig.toml changed", steps: [["full"]] },
  { name: "a root tsconfig", paths: ["docs/design.md", "tsconfig.json"], line: "land: full: tsconfig.json changed", steps: [["full"]] },
  { name: "another root tsconfig", paths: ["tsconfig.base.json"], line: "land: full: tsconfig.base.json changed", steps: [["full"]] },
  { name: "the justfile", paths: ["justfile"], line: "land: full: justfile changed", steps: [["full"]] },
  { name: "a tool", paths: ["tools/graph.ts"], line: "land: full: tools/graph.ts changed (tools/)", steps: [["full"]] },
  { name: "a tool with a space", paths: ["tools/a b.sh"], line: "land: full: tools/a b.sh changed (tools/)", steps: [["full"]] },
  { name: "a new package", paths: ["packages/cloudflare/src/a.ts"], line: "land: full: packages/cloudflare/src/a.ts is in no package of the workspace", steps: [["full"]] },
  { name: "a file in packages/ itself", paths: ["packages/README"], line: "land: full: packages/README is in no package of the workspace", steps: [["full"]] },
  { name: "the old code", paths: ["ref/src/server.ts"], line: "land: full: ref/src/server.ts is in no known place", steps: [["full"]] },
  { name: "an unknown file at the root", paths: [".gitignore"], line: "land: full: .gitignore is in no known place", steps: [["full"]] }
]

for (const row of TABLE) {
  test("scope: " + row.name, () => {
    expect(scope(row.paths, row.tree ?? TREE)).toEqual({ line: row.line, steps: row.steps })
  })
}

// A small workspace in a temporary directory: `files`, paths from the root
// and their text.
const workspace = (files: Record<string, string>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "everchat-land-"))
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  return root
}

test("read: the workspace's dependencies, entries and files, and their imports", () => {
  const root = workspace({
    "packages/core/package.json": JSON.stringify({
      name: "@everchat/core",
      exports: { "./store": "./src/store.ts", "./odd": { bun: "./src/odd.ts" } },
      dependencies: { effect: "4.1.2" },
      devDependencies: { "@everchat/local": "workspace:*" }
    }),
    "packages/core/src/store.ts": `import { a } from "./a.ts"\nimport type { T } from "./t.ts"\nimport { Effect } from "effect"\nexport const s = [a, Effect]\n`,
    "packages/core/src/a.ts": `export const a = 1\n`,
    "packages/core/src/t.ts": `export type T = 1\n`,
    "packages/core/src/x.d.ts": `export declare const x: 1\n`,
    "packages/core/node_modules/y/index.ts": `export const y = 1\n`,
    "packages/local/package.json": JSON.stringify({
      name: "@everchat/local",
      exports: { "./testing": "./tests/help.ts" },
      dependencies: { "@everchat/core": "workspace:*" },
      peerDependencies: { "@everchat/mcp": "workspace:*" }
    }),
    "packages/local/tests/help.ts": `import "@everchat/core/store"\n`,
    "packages/mcp/package.json": JSON.stringify({ name: "@everchat/mcp", exports: "./src/client.ts", optionalDependencies: { "@everchat/core": "workspace:*" } }),
    "packages/notes/README.md": `no manifest\n`,
    "tools/a.test.ts": `import { h } from "./help.ts"\nimport fs from "node:fs"\nexport const a = [h, fs]\n`,
    "tools/help.ts": `import { x } from "@everchat/local/testing"\nexport const h = x\n`,
    "tools/deep/c.test.ts": `import "@everchat/mcp"\n`
  })
  expect(members(root)).toEqual([
    { name: "@everchat/core", dir: "core", dependencies: [], devDependencies: ["@everchat/local"], exports: { "./store": "packages/core/src/store.ts" } },
    { name: "@everchat/local", dir: "local", dependencies: ["@everchat/core", "@everchat/mcp"], devDependencies: [], exports: { "./testing": "packages/local/tests/help.ts" } },
    { name: "@everchat/mcp", dir: "mcp", dependencies: ["@everchat/core"], devDependencies: [], exports: { ".": "packages/mcp/src/client.ts" } }
  ])
  expect(read(root).files).toEqual([
    { file: "packages/core/src/a.ts", imports: [] },
    { file: "packages/core/src/store.ts", imports: ["./a.ts", "effect"] },
    { file: "packages/core/src/t.ts", imports: [] },
    { file: "packages/local/tests/help.ts", imports: ["@everchat/core/store"] },
    { file: "tools/a.test.ts", imports: ["./help.ts", "node:fs"] },
    { file: "tools/deep/c.test.ts", imports: ["@everchat/mcp"] },
    { file: "tools/help.ts", imports: ["@everchat/local/testing"] }
  ])
})

test("the store: the file of the core's entry ./store, and what it imports, not a file by its name", () => {
  // The entry moved to a new file; the old one is left in place.
  const root = workspace({
    "packages/core/package.json": JSON.stringify({ name: "@everchat/core", exports: { "./store": "./src/storeentry.ts", "./memory": "./src/memory.ts" } }),
    "packages/core/src/storeentry.ts": `import { part } from "./part.ts"\nexport const store = part\n`,
    "packages/core/src/part.ts": `export const part = 1\n`,
    "packages/core/src/store.ts": `export const old = 1\n`,
    "packages/core/src/memory.ts": `export const memory = 1\n`,
    "packages/mariadb/package.json": JSON.stringify({ name: "@everchat/mariadb", exports: { "./store": "./src/mariadb.ts" }, dependencies: { "@everchat/core": "workspace:*" } }),
    "packages/mariadb/src/mariadb.ts": `import { store } from "@everchat/core/store"\nexport const m = store\n`,
    "tools/a.ts": `export const a = 1\n`
  })
  const tree = read(root)
  const tiers = (file: string) => scope([file], tree).steps.map((step) => step[0])
  expect(tiers("packages/core/src/storeentry.ts")).toEqual(["check", "test", "test-mariadb"])
  expect(tiers("packages/core/src/part.ts")).toEqual(["check", "test", "test-mariadb"])
  expect(tiers("packages/core/package.json")).toEqual(["check", "test", "test-mariadb"])
  expect(tiers("packages/core/src/store.ts")).toEqual(["check", "test"])
  expect(tiers("packages/core/src/memory.ts")).toEqual(["check", "test"])
})

// A git repository in a temporary directory, with one commit.
const repository = (files: Record<string, string>) => {
  const root = workspace(files)
  const git = (...args: Array<string>) => {
    const done = Bun.spawnSync(["git", "-c", "user.name=land", "-c", "user.email=land@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" })
    if (done.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + done.stderr.toString())
    return done.stdout.toString()
  }
  git("init", "-q", "-b", "main")
  git("add", "--", ".")
  git("commit", "-q", "--no-verify", "-m", "one")
  return { root, git }
}

test("changes: an edit that is staged, and then undone in the work tree only", () => {
  const file = "packages/mariadb/src/a b.ts"
  const { root, git } = repository({ [file]: "one\n", "docs/x.md": "x\n" })
  fs.writeFileSync(path.join(root, file), "two\n")
  git("add", "--", file)
  fs.writeFileSync(path.join(root, file), "one\n")
  // A diff of the work tree against HEAD does not see it.
  expect(git("diff", "--name-only", "HEAD")).toBe("")
  expect(changes(root, "HEAD")).toEqual([file])
})

test("changes: the commits since the base, the index, the work tree, and the untracked files", () => {
  const { root, git } = repository({ "a.ts": "a\n", "b.ts": "b\n", "c.ts": "c\n", ".gitignore": "ignored.ts\n" })
  fs.writeFileSync(path.join(root, "a.ts"), "a2\n")
  git("commit", "-q", "--no-verify", "-am", "two")
  fs.writeFileSync(path.join(root, "b.ts"), "b2\n")
  git("add", "--", "b.ts")
  fs.writeFileSync(path.join(root, "c.ts"), "c2\n")
  fs.writeFileSync(path.join(root, "d e.ts"), "d\n")
  fs.writeFileSync(path.join(root, "ignored.ts"), "i\n")
  expect(changes(root, "HEAD~1")).toEqual(["a.ts", "b.ts", "c.ts", "d e.ts"])
  expect(changes(root, "HEAD")).toEqual(["b.ts", "c.ts", "d e.ts"])
})

test("the base: one argument, or --base and one", () => {
  expect(baseOf([])).toBe("main")
  expect(baseOf(["main"])).toBe("main")
  expect(baseOf(["--base", "abc123"])).toBe("abc123")
  expect(baseOf(["--base=abc123"])).toBe("abc123")
  expect(baseOf(["--base"])).toBe(null)
  expect(baseOf(["--base="])).toBe(null)
  expect(baseOf(["--base", ""])).toBe(null)
  expect(baseOf(["-x"])).toBe(null)
  expect(baseOf(["a", "b"])).toBe(null)
})
