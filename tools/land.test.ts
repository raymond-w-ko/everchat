// Tests of the landing check's scope (land.ts): a table of changed paths
// and what they run, on a small tree written out as a literal, shaped as
// today's workspace; then the readers of the tree and the store's walk, on
// small workspaces in a temporary directory; the changed paths, in a git
// repository in a temporary directory; and the arguments.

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
// and a few of their entries: local, mariadb, openai and sqlite export a
// test's file; host, the hosted entry, imports server, aws, mariadb, mcp,
// openai and stack, and no package imports it; only host imports aws; local and host import stack (the stack
// of a host's chat), which imports neither of them, nor mariadb.
const MEMBERS = [
  member("aws", ["mariadb"], [], { "./credentials": "src/credentials.ts" }),
  member("codemode", ["core"], ["sqlite"], { "./thread": "src/thread.ts" }),
  member("core", [], ["local", "sqlite"], { "./memory": "src/memory.ts", "./store": "src/store.ts" }),
  member("host", ["aws", "core", "mariadb", "mcp", "openai", "server", "stack"], [], {}),
  member("local", ["codemode", "core", "mcp", "openai", "server", "sqlite", "stack", "wakeups"], [], { "./shell": "src/shell.ts", "./testing": "tests/help.ts" }),
  member("mariadb", ["core", "sqlite"], [], { "./store": "src/mariadb.ts", "./testing": "tests/server.ts" }),
  member("mcp", ["core"], [], { ".": "src/client.ts" }),
  member("openai", ["core"], [], { ".": "src/openai.ts", "./testing": "tests/wire.ts" }),
  member("server", ["core"], ["local", "sqlite", "stack"], { ".": "src/index.ts" }),
  member("sqlite", ["core"], [], { "./bun": "src/sqlite.ts", "./testing": "tests/help.ts" }),
  member("stack", ["codemode", "core"], ["openai", "sqlite"], { ".": "src/stack.ts" }),
  member("wakeups", ["core"], ["local", "sqlite"], { "./time": "src/time.ts" })
]

// The files that the planner reads: the core's store, and `tools/`.
const FILES: ReadonlyArray<Source> = Object.entries({
  "packages/core/src/memory.ts": ["./store.ts", "effect"],
  "packages/core/src/store.ts": ["effect"],
  "tools/graph.ts": [],
  "tools/graph.test.ts": ["./graph.ts", "node:fs"],
  // A file that the planner cannot follow, which no test imports: it
  // changes nothing.
  "tools/golden.ts": ["../ref/src/memory.ts"],
  "tools/scratch.test.ts": ["@everchat/mariadb/testing"]
}).map(([file, imports]) => ({ file, imports }))

const TREE: Tree = { members: MEMBERS, files: FILES, links: [] }

// The tree with `files` beside its own.
const withFiles = (files: Record<string, ReadonlyArray<string> | null>): Tree => ({
  members: MEMBERS,
  files: [...FILES, ...Object.entries(files).map(([file, imports]) => ({ file, imports }))],
  links: []
})

const ALL = ["packages/aws/", "packages/codemode/", "packages/core/", "packages/host/", "packages/local/", "packages/mariadb/", "packages/mcp/", "packages/openai/", "packages/server/", "packages/sqlite/", "packages/stack/", "packages/wakeups/", "./tools/scratch.test.ts"]
// local, and the packages that name it for its exported test's file; not
// host, which imports the stack and not local.
const LOCAL = ["packages/core/", "packages/local/", "packages/server/", "packages/wakeups/"]
// The packages that the stack reaches: local (and its importers), and host.
const STACK = ["packages/core/", "packages/host/", "packages/local/", "packages/server/", "packages/stack/", "packages/wakeups/"]
const ALL_LINE = "changed core; importers aws codemode host local mariadb mcp openai server sqlite stack wakeups; tools tools/scratch.test.ts"
// The hosted entry's end to end file, alone, when host is reached and the
// MariaDB tier does not run.
const HOSTED = ["alone", "packages/host/tests/hosted.test.ts"]
const HOSTED_LINE = "alone packages/host/tests/hosted.test.ts (host reached)"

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
  // aws: host alone imports it, so the hosted entry's file runs alone.
  {
    name: "aws: host imports it, and nothing else",
    paths: ["packages/aws/src/credentials.ts"],
    line: "land: check, test (changed aws; importers host), " + HOSTED_LINE,
    steps: [["check"], ["test", "packages/aws/", "packages/host/"], HOSTED]
  },
  // mariadb: aws and host import it, and no package imports host; local and the
  // stack do not import it. So a change of mariadb reaches neither local
  // nor the executable's tier; a test of tools/ imports it. The MariaDB
  // tier runs the hosted entry's file, so it does not run alone.
  {
    name: "mariadb, with the MariaDB tier: aws and host import it, and no package host, so local is not reached",
    paths: ["packages/mariadb/src/mariadb.ts"],
    line: "land: check, test (changed mariadb; importers aws host; tools tools/scratch.test.ts), test-mariadb (packages/mariadb/src/mariadb.ts)",
    steps: [["check"], ["test", "packages/aws/", "packages/host/", "packages/mariadb/", "./tools/scratch.test.ts"], ["test-mariadb"]]
  },
  {
    name: "a package that local, the stack and host import: the hosted entry's file alone",
    paths: ["packages/openai/src/openai.ts"],
    line: "land: check, test (changed openai; importers core host local server stack wakeups), test-build (local reached), " + HOSTED_LINE,
    steps: [["check"], ["test", "packages/core/", "packages/host/", "packages/local/", "packages/openai/", "packages/server/", "packages/stack/", "packages/wakeups/"], ["test-build"], HOSTED]
  },
  {
    name: "a path with a space",
    paths: ["packages/mcp/src/a b.ts"],
    line: `land: check, test (changed mcp; importers core host local server wakeups), test-build (local reached), ${HOSTED_LINE}`,
    steps: [["check"], ["test", "packages/core/", "packages/host/", "packages/local/", "packages/mcp/", "packages/server/", "packages/wakeups/"], ["test-build"], HOSTED]
  },
  {
    name: "local: the packages whose tests import it, and not host",
    paths: ["packages/local/src/main.ts"],
    line: "land: check, test (changed local; importers core server wakeups), test-build (local reached)",
    steps: [["check"], ["test", ...LOCAL], ["test-build"]]
  },
  {
    name: "a package's .md that is not its AGENTS.md: a test may read it",
    paths: ["packages/codemode/src/pi/LICENSE.md"],
    line: "land: check, test (changed codemode; importers core host local server stack wakeups), test-build (local reached), " + HOSTED_LINE,
    steps: [["check"], ["test", "packages/codemode/", ...STACK], ["test-build"], HOSTED]
  },
  {
    name: "a package's manifest is a change of the package",
    paths: ["packages/wakeups/package.json", "docs/design.md"],
    line: "land: check, test (changed wakeups; importers core local server), test-build (local reached)",
    steps: [["check"], ["test", ...LOCAL], ["test-build"]]
  },
  // A package that names a reached one only in its devDependencies is
  // reached in its tests, and reaches the packages that name it only when
  // it exports a test's file.
  {
    name: "an exported test's file of a package reached in its tests",
    tree: {
      members: MEMBERS.map((one) =>
        one.dir === "mcp"
          ? member("mcp", ["core"], ["openai"], { ".": "src/client.ts", "./testing": "tests/help.ts" })
          : one.dir === "codemode"
          ? member("codemode", ["core"], ["mcp", "sqlite"], { "./thread": "src/thread.ts" })
          : one
      ),
      files: FILES,
      links: []
    },
    paths: ["packages/openai/src/openai.ts"],
    line: "land: check, test (changed openai; importers codemode core host local mcp server stack wakeups), test-build (local reached), " + HOSTED_LINE,
    steps: [["check"], ["test", "packages/codemode/", "packages/core/", "packages/host/", "packages/local/", "packages/mcp/", "packages/openai/", "packages/server/", "packages/stack/", "packages/wakeups/"], ["test-build"], HOSTED]
  },
  {
    name: "a development package with no test's file reaches no further",
    tree: { members: MEMBERS.map((one) => (one.dir === "mcp" ? member("mcp", ["core"], ["mariadb"], { ".": "src/client.ts" }) : one)), files: FILES, links: [] },
    paths: ["packages/mariadb/src/mariadb.ts"],
    line: "land: check, test (changed mariadb; importers aws host mcp; tools tools/scratch.test.ts), test-mariadb (packages/mariadb/src/mariadb.ts)",
    steps: [["check"], ["test", "packages/aws/", "packages/host/", "packages/mariadb/", "packages/mcp/", "./tools/scratch.test.ts"], ["test-mariadb"]]
  },
  {
    name: "the core: every package",
    paths: ["packages/core/src/memory.ts"],
    line: "land: check, test (" + ALL_LINE + "), test-build (local reached), " + HOSTED_LINE,
    steps: [["check"], ["test", ...ALL], ["test-build"], HOSTED]
  },
  {
    name: "the core's store: every package, and the MariaDB tier",
    paths: ["packages/core/src/store.ts"],
    line: "land: check, test (" + ALL_LINE + "), test-build (local reached), test-mariadb (packages/core/src/store.ts)",
    steps: [["check"], ["test", ...ALL], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "the core's manifest is a change of the store: it may move the entry ./store",
    paths: ["packages/core/package.json"],
    line: "land: check, test (" + ALL_LINE + "), test-build (local reached), test-mariadb (packages/core/package.json)",
    steps: [["check"], ["test", ...ALL], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "with no entry ./store, each path of the core is the store's",
    tree: { members: MEMBERS.map((one) => (one.dir === "core" ? { ...one, exports: { "./memory": "packages/core/src/memory.ts" } } : one)), files: FILES, links: [] },
    paths: ["packages/core/src/memory.ts"],
    line: "land: check, test (" + ALL_LINE + "), test-build (local reached), test-mariadb (packages/core/src/memory.ts)",
    steps: [["check"], ["test", ...ALL], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "sqlite: its importers, not openai and mcp",
    paths: ["packages/sqlite/src/sql.ts"],
    line: "land: check, test (changed sqlite; importers aws codemode core host local mariadb server stack wakeups; tools tools/scratch.test.ts), test-build (local reached), test-mariadb (packages/sqlite/src/sql.ts)",
    steps: [["check"], ["test", "packages/aws/", "packages/codemode/", "packages/core/", "packages/host/", "packages/local/", "packages/mariadb/", "packages/server/", "packages/sqlite/", "packages/stack/", "packages/wakeups/", "./tools/scratch.test.ts"], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "the schema: mariadb, its importers, and the MariaDB tier",
    paths: ["schema/mariadb-admin/seed.sql", "schema/mariadb/everchat/msg.sql"],
    line: "land: check, test (changed mariadb; importers aws host; tools tools/scratch.test.ts), test-mariadb (schema/mariadb-admin/seed.sql and 1 more)",
    steps: [["check"], ["test", "packages/aws/", "packages/host/", "packages/mariadb/", "./tools/scratch.test.ts"], ["test-mariadb"]]
  },
  // The hosted entry: a change of its entry, of its stack, or of the
  // server, runs its end to end file alone (it needs a MariaDB server, and
  // the unit tier skips it), as the MariaDB tier would.
  {
    name: "the hosted entry: its file alone, and no importer",
    paths: ["packages/host/src/main.ts"],
    line: "land: check, test (changed host), " + HOSTED_LINE,
    steps: [["check"], ["test", "packages/host/"], HOSTED]
  },
  {
    name: "the stack: local, which imports it, with its importers, and host: the hosted entry's file alone",
    paths: ["packages/stack/src/stack.ts"],
    line: "land: check, test (changed stack; importers core host local server wakeups), test-build (local reached), " + HOSTED_LINE,
    steps: [["check"], ["test", ...STACK], ["test-build"], HOSTED]
  },
  {
    name: "the server: the hosted entry's file alone",
    paths: ["packages/server/src/serve.ts"],
    line: "land: check, test (changed server; importers core host local wakeups), test-build (local reached), " + HOSTED_LINE,
    steps: [["check"], ["test", "packages/core/", "packages/host/", "packages/local/", "packages/server/", "packages/wakeups/"], ["test-build"], HOSTED]
  },
  {
    name: "the schema's page: the tests that read it, and no importer",
    paths: ["docs/schema.html"],
    line: "land: check, test (tests that read docs/schema.html: mariadb sqlite)",
    steps: [["check"], ["test", "packages/mariadb/", "packages/sqlite/"]]
  },
  {
    name: "the guide of a deployment: the tests that read it, and neither the hosted entry's file nor a tier",
    paths: ["docs/deploy.md"],
    line: "land: check, test (tests that read docs/deploy.md: host)",
    steps: [["check"], ["test", "packages/host/"]]
  },
  // The tests of tools/.
  {
    name: "a test of tools/ that imports a package through a helper of tools/",
    tree: withFiles({ "tools/sample.test.ts": ["./sample.ts"], "tools/sample.ts": ["@everchat/local/testing", "@everchat/core/memory"] }),
    paths: ["packages/local/src/main.ts"],
    line: "land: check, test (changed local; importers core server wakeups; tools tools/sample.test.ts), test-build (local reached)",
    steps: [["check"], ["test", ...LOCAL, "./tools/sample.test.ts"], ["test-build"]]
  },
  {
    name: "a test of tools/ that the walk cannot follow runs with any package",
    tree: withFiles({ "tools/odd.test.ts": ["./odd"], "tools/broken.test.ts": ["./broken.ts"], "tools/broken.ts": null }),
    paths: ["packages/openai/src/openai.ts"],
    line: "land: check, test (changed openai; importers core host local server stack wakeups; tools tools/broken.test.ts tools/odd.test.ts), test-build (local reached), " + HOSTED_LINE,
    steps: [["check"], ["test", "packages/core/", "packages/host/", "packages/local/", "packages/openai/", "packages/server/", "packages/stack/", "packages/wakeups/", "./tools/broken.test.ts", "./tools/odd.test.ts"], ["test-build"], HOSTED]
  },
  {
    name: "a test of tools/ whose path holds a space runs as tools/",
    tree: withFiles({ "tools/a b.test.ts": ["@everchat/mariadb/testing"] }),
    paths: ["packages/mariadb/src/mariadb.ts"],
    line: "land: check, test (changed mariadb; importers aws host; tools tools/a b.test.ts tools/scratch.test.ts), test-mariadb (packages/mariadb/src/mariadb.ts)",
    steps: [["check"], ["test", "packages/aws/", "packages/host/", "packages/mariadb/", "tools/"], ["test-mariadb"]]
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

// Today's manifests, read from this tree: the table's members hold their
// workspace dependencies; no package names host, the hosted entry, in any
// field, so it closes no cycle; the stack names neither local, host nor
// mariadb; and local's dependencies, closed, hold neither mariadb nor host,
// so a change of the store on MariaDB does not reach local or the
// executable's tier.
test("today's manifests: the table's, with host named by none, and no mariadb or host under local", () => {
  const today = members(path.join(import.meta.dir, ".."))
  const deps = (list: ReadonlyArray<{ readonly dir: string; readonly dependencies: ReadonlyArray<string>; readonly devDependencies: ReadonlyArray<string> }>) =>
    list.map((one) => ({ dir: one.dir, dependencies: [...one.dependencies].sort(), devDependencies: [...one.devDependencies].sort() }))
  expect(deps(today)).toEqual(deps(MEMBERS))
  expect(today.filter((one) => [...one.dependencies, ...one.devDependencies].includes("@everchat/host")).map((one) => one.dir)).toEqual([])
  const stack = today.find((one) => one.dir === "stack")
  expect(stack === undefined ? null : [...stack.dependencies, ...stack.devDependencies].filter((name) => ["@everchat/local", "@everchat/host", "@everchat/mariadb"].includes(name))).toEqual([])
  const closure = new Set<string>()
  const walk = (name: string) => {
    for (const next of today.find((one) => one.name === name)?.dependencies ?? []) {
      if (!closure.has(next)) {
        closure.add(next)
        walk(next)
      }
    }
  }
  walk("@everchat/local")
  expect([...closure].sort()).toEqual(["codemode", "core", "mcp", "openai", "server", "sqlite", "stack", "wakeups"].map((one) => "@everchat/" + one))
})

// A small workspace in a temporary directory, an empty git repository:
// `files`, paths from the root and their text.
const workspace = (files: Record<string, string>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "everchat-land-"))
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  const done = Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: root, stdout: "pipe", stderr: "pipe" })
  if (done.exitCode !== 0) throw new Error("git init: " + done.stderr.toString())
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

// A core whose entry ./store re-exports from `imports`, an import of its
// own entry; and the core's other files.
const storeTree = (imports: string) =>
  read(workspace({
    "packages/core/package.json": JSON.stringify({
      name: "@everchat/core",
      exports: { "./store": "./src/store.ts", "./storepart": "./src/storepart.ts", "./memory": "./src/memory.ts" }
    }),
    "packages/core/src/store.ts": `export * from "${imports}"\n`,
    "packages/core/src/storepart.ts": `import { Schema } from "effect"\nexport const part = Schema\n`,
    "packages/core/src/memory.ts": `export const memory = 1\n`,
    "tools/a.ts": `export const a = 1\n`
  }))

test("the store: the walk follows an import of the core's own entry to its file", () => {
  const tree = storeTree("@everchat/core/storepart")
  const tiers = (file: string) => scope([file], tree).steps.map((step) => step[0])
  expect(tiers("packages/core/src/storepart.ts")).toEqual(["check", "test", "test-mariadb"])
  expect(tiers("packages/core/src/store.ts")).toEqual(["check", "test", "test-mariadb"])
  expect(tiers("packages/core/src/memory.ts")).toEqual(["check", "test"])
})

test("the store: an import that the walk cannot follow makes each path of the core the store's", () => {
  for (const imports of ["@everchat/core/nothing", "./nothing.ts", "./storepart"]) {
    const tree = storeTree(imports)
    expect([imports, scope(["packages/core/src/memory.ts"], tree).steps.map((step) => step[0])]).toEqual([imports, ["check", "test", "test-mariadb"]])
  }
})

// A git repository in a temporary directory, with one commit.
const repository = (files: Record<string, string>) => repositoryAt(workspace(files))

// The workspace at `root`, with its files in one commit.
const repositoryAt = (root: string) => {
  const git = (...args: Array<string>) => {
    const done = Bun.spawnSync(["git", "-c", "user.name=land", "-c", "user.email=land@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" })
    if (done.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + done.stderr.toString())
    return done.stdout.toString()
  }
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

// A workspace with one package, mcp, in a git repository; `link`, a
// symlink to make before the commit (tracked) or after it (untracked).
const linked = (link: { readonly at: string; readonly tracked: boolean } | null) => {
  const files = {
    "packages/mcp/package.json": JSON.stringify({ name: "@everchat/mcp", exports: { ".": "./src/a.ts" } }),
    "packages/mcp/src/a.ts": `export const a = 1\n`,
    "tools/a.ts": `export const a = 1\n`
  }
  const make = (root: string) => fs.symlinkSync("a.ts", path.join(root, link!.at))
  const root = workspace(files)
  if (link?.tracked) make(root)
  repositoryAt(root)
  if (link !== null && !link.tracked) make(root)
  fs.writeFileSync(path.join(root, "packages/mcp/src/a.ts"), `export const a = 2\n`)
  const paths = changes(root, "HEAD")
  return { paths, plan: scope(paths, read(root, paths)) }
}

test("a tracked symlink: the full check", () => {
  expect(linked({ at: "packages/mcp/src/link.ts", tracked: true })).toEqual({
    paths: ["packages/mcp/src/a.ts"],
    plan: { line: "land: full: a symlink in the tree (packages/mcp/src/link.ts)", steps: [["full"]] }
  })
})

test("an untracked symlink in the change: the full check", () => {
  expect(linked({ at: "packages/mcp/src/b.ts", tracked: false })).toEqual({
    paths: ["packages/mcp/src/a.ts", "packages/mcp/src/b.ts"],
    plan: { line: "land: full: a symlink in the tree (packages/mcp/src/b.ts)", steps: [["full"]] }
  })
})

test("no symlink: the selection of the change", () => {
  expect(linked(null)).toEqual({
    paths: ["packages/mcp/src/a.ts"],
    plan: { line: "land: check, test (changed mcp)", steps: [["check"], ["test", "packages/mcp/"]] }
  })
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
