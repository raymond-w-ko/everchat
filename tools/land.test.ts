// Tests of the landing check's scope (land.ts): a table of changed paths
// and what they run, on a tree with today's workspace written out as a
// literal; then the readers of the tree, on a small workspace in a
// temporary directory, and the arguments.

import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { baseOf, members, read, scope, type Tree } from "./land.ts"

const member = (dir: string, dependencies: Array<string>, devDependencies: Array<string>, testExports: boolean) => ({
  name: "@everchat/" + dir,
  dir,
  dependencies: dependencies.map((one) => "@everchat/" + one),
  devDependencies: devDependencies.map((one) => "@everchat/" + one),
  testExports
})

// Today's workspace: the packages' `workspace:*` dependencies, and which
// packages export a test's file.
const TREE: Tree = {
  members: [
    member("codemode", ["core"], ["sqlite"], false),
    member("core", [], ["local", "sqlite"], false),
    member("local", ["codemode", "core", "mcp", "openai", "server", "sqlite", "wakeups"], [], true),
    member("mariadb", ["core", "sqlite"], [], true),
    member("mcp", ["core"], [], false),
    member("openai", ["core"], [], false),
    member("server", ["core"], ["local", "sqlite"], false),
    member("sqlite", ["core"], [], true),
    member("wakeups", ["core"], ["local", "sqlite"], false)
  ],
  store: ["packages/core/src/store.ts"],
  tools: [
    { file: "tools/graph.test.ts", imports: [] },
    { file: "tools/land.test.ts", imports: [] },
    { file: "tools/scratch.test.ts", imports: ["@everchat/mariadb"] },
    { file: "tools/tmproot.test.ts", imports: [] },
    { file: "tools/words.test.ts", imports: ["effect"] }
  ]
}

const ALL = ["packages/codemode/", "packages/core/", "packages/local/", "packages/mariadb/", "packages/mcp/", "packages/openai/", "packages/server/", "packages/sqlite/", "packages/wakeups/", "tools/scratch.test.ts"]
const LOCAL = ["packages/core/", "packages/local/", "packages/server/", "packages/wakeups/"]

const TABLE: ReadonlyArray<{ readonly name: string; readonly paths: ReadonlyArray<string>; readonly line: string; readonly steps: ReadonlyArray<ReadonlyArray<string>> }> = [
  // No change, and docs only: the types alone.
  { name: "no change", paths: [], line: "land: check only: no change", steps: [["check"]] },
  {
    name: "docs only",
    paths: [".everturn/instructions.md", "AGENTS.md", "LICENSE", "README.md", "docs/design.md", "docs/notes.md", "packages/core/AGENTS.md", "ref/README.md", "tools/notes.md"],
    line: "land: check only: docs only",
    steps: [["check"]]
  },
  { name: "a doc with a space", paths: ["docs/a b.md"], line: "land: check only: docs only", steps: [["check"]] },
  // A leaf: no package imports mariadb; a test of tools/ does.
  {
    name: "a leaf package, with the MariaDB tier",
    paths: ["packages/mariadb/src/client.ts"],
    line: "land: check, test (changed mariadb; tools tools/scratch.test.ts), test-mariadb (packages/mariadb/src/client.ts)",
    steps: [["check"], ["test", "packages/mariadb/", "tools/scratch.test.ts"], ["test-mariadb"]]
  },
  {
    name: "a package that local imports",
    paths: ["packages/openai/src/openai.ts"],
    line: "land: check, test (changed openai; importers core local server wakeups), test-build (local reached)",
    steps: [["check"], ["test", "packages/core/", "packages/local/", "packages/openai/", "packages/server/", "packages/wakeups/"], ["test-build"]]
  },
  {
    name: "a path with a space",
    paths: ["packages/mcp/src/a b.ts"],
    line: "land: check, test (changed mcp; importers core local server wakeups), test-build (local reached)",
    steps: [["check"], ["test", "packages/core/", "packages/local/", "packages/mcp/", "packages/server/", "packages/wakeups/"], ["test-build"]]
  },
  {
    name: "local: the packages whose tests import it",
    paths: ["packages/local/src/main.ts"],
    line: "land: check, test (changed local; importers core server wakeups), test-build (local reached)",
    steps: [["check"], ["test", ...LOCAL], ["test-build"]]
  },
  {
    name: "a package's .md that is not its AGENTS.md: a test may read it",
    paths: ["packages/codemode/src/pi/LICENSE.md"],
    line: "land: check, test (changed codemode; importers core local server wakeups), test-build (local reached)",
    steps: [["check"], ["test", "packages/codemode/", ...LOCAL], ["test-build"]]
  },
  {
    name: "a package's manifest is a change of the package",
    paths: ["packages/wakeups/package.json", "docs/design.md"],
    line: "land: check, test (changed wakeups; importers core local server), test-build (local reached)",
    steps: [["check"], ["test", ...LOCAL], ["test-build"]]
  },
  {
    name: "the core: every package",
    paths: ["packages/core/src/memory.ts"],
    line: "land: check, test (changed core; importers codemode local mariadb mcp openai server sqlite wakeups; tools tools/scratch.test.ts), test-build (local reached)",
    steps: [["check"], ["test", ...ALL], ["test-build"]]
  },
  {
    name: "the core's store: every package, and the MariaDB tier",
    paths: ["packages/core/src/store.ts"],
    line: "land: check, test (changed core; importers codemode local mariadb mcp openai server sqlite wakeups; tools tools/scratch.test.ts), test-build (local reached), test-mariadb (packages/core/src/store.ts)",
    steps: [["check"], ["test", ...ALL], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "sqlite: its importers, not openai and mcp",
    paths: ["packages/sqlite/src/sql.ts"],
    line: "land: check, test (changed sqlite; importers codemode core local mariadb server wakeups; tools tools/scratch.test.ts), test-build (local reached), test-mariadb (packages/sqlite/src/sql.ts)",
    steps: [["check"], ["test", "packages/codemode/", "packages/core/", "packages/local/", "packages/mariadb/", "packages/server/", "packages/sqlite/", "packages/wakeups/", "tools/scratch.test.ts"], ["test-build"], ["test-mariadb"]]
  },
  {
    name: "the schema: mariadb, and the MariaDB tier",
    paths: ["schema/mariadb-admin/seed.sql", "schema/mariadb/everchat/msg.sql"],
    line: "land: check, test (changed mariadb; tools tools/scratch.test.ts), test-mariadb (schema/mariadb-admin/seed.sql and 1 more)",
    steps: [["check"], ["test", "packages/mariadb/", "tools/scratch.test.ts"], ["test-mariadb"]]
  },
  {
    name: "the schema's page: the tests that read it, and no importer",
    paths: ["docs/schema.html"],
    line: "land: check, test (tests that read docs/schema.html: mariadb sqlite)",
    steps: [["check"], ["test", "packages/mariadb/", "packages/sqlite/"]]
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
    expect(scope(row.paths, TREE)).toEqual({ line: row.line, steps: row.steps })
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

test("read: the workspace's dependencies, the store's files, and what the tools' tests import", () => {
  const root = workspace({
    "packages/core/package.json": JSON.stringify({
      name: "@everchat/core",
      exports: { "./store": "./src/store.ts" },
      dependencies: { effect: "4.1.2" },
      devDependencies: { "@everchat/local": "workspace:*" }
    }),
    "packages/core/src/store.ts": `import { a } from "./a.ts"\nimport type { T } from "./t.ts"\nimport { Effect } from "effect"\nexport const s = [a, Effect]\n`,
    "packages/core/src/a.ts": `import "../../local/src/x.ts"\nexport const a = 1\n`,
    "packages/core/src/t.ts": `export type T = 1\n`,
    "packages/local/package.json": JSON.stringify({
      name: "@everchat/local",
      exports: { "./testing": "./tests/help.ts", "./x": "./src/x.ts" },
      dependencies: { "@everchat/core": "workspace:*" },
      peerDependencies: { "@everchat/mcp": "workspace:*" }
    }),
    "packages/local/src/x.ts": `export const x = 1\n`,
    "packages/mcp/package.json": JSON.stringify({ name: "@everchat/mcp", exports: "./src/client.ts", optionalDependencies: { "@everchat/core": "workspace:*" } }),
    "packages/notes/README.md": `no manifest\n`,
    "tools/a.test.ts": `import { h } from "./help.ts"\nimport fs from "node:fs"\nexport const a = [h, fs]\n`,
    "tools/help.ts": `import { x } from "@everchat/local/x"\nexport const h = x\n`,
    "tools/b.ts": `import "@everchat/core/store"\n`,
    "tools/deep/c.test.ts": `import "@everchat/mcp"\n`
  })
  expect(members(root)).toEqual([
    { name: "@everchat/core", dir: "core", dependencies: [], devDependencies: ["@everchat/local"], testExports: false },
    { name: "@everchat/local", dir: "local", dependencies: ["@everchat/core", "@everchat/mcp"], devDependencies: [], testExports: true },
    { name: "@everchat/mcp", dir: "mcp", dependencies: ["@everchat/core"], devDependencies: [], testExports: false }
  ])
  const tree = read(root)
  // The store's walk stays in the core, and skips a type import.
  expect(tree.store).toEqual(["packages/core/src/a.ts", "packages/core/src/store.ts"])
  expect(tree.tools).toEqual([
    { file: "tools/a.test.ts", imports: ["@everchat/local"] },
    { file: "tools/deep/c.test.ts", imports: ["@everchat/mcp"] }
  ])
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
