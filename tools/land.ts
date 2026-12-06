// Land
// ====
// The landing check: `just land <base>` (or `just land --base <commit>`;
// with no base, `main`). It runs only what the change since the base can
// break, so that a change to one package lands in minutes and not in the
// whole `just full`. The recipe is a thin wrapper of this script: `bun
// tools/land.ts <just> <justfile> [<base> | --base <base>]`.
//
// The change: the paths of `git diff --name-only <base>...HEAD`, and the
// work tree's own (staged, unstaged, and untracked files that git does not
// ignore). A rename counts as its two paths.
//
// The rules, decided on each changed path, in this order:
//
// - full: the root's `package.json`, `bun.lock`, `bunfig.toml`, a root
//   `tsconfig*.json`, the `justfile`, a path in `tools/` that is not a
//   `.md` file, a path under `packages/` that is in no package of the
//   workspace, and each path that no rule below names (`ref/`,
//   `.gitignore`, a new place). Every tier depends on these, or the script
//   does not know what depends on them: it runs `just full`, and nothing
//   else.
// - the schema: a path in `schema/` is a change of `packages/mariadb`
//   (its tests read the schema's files), and runs the MariaDB tier.
// - `docs/schema.html`: the tests of `packages/sqlite` and of
//   `packages/mariadb` read it, so it runs the test files of those two
//   packages (not of their importers).
// - docs: any other path in `docs/`, a `.md` file outside `packages/`,
//   `LICENSE`, and a package's own `AGENTS.md` (`packages/<name>/AGENTS.md`).
//   No test reads them. A change of docs only runs `just check` alone.
//   Another `.md` file in a package is a change of the package: a test may
//   read it (`packages/codemode/src/pi/LICENSE.md`).
// - a package: each other path in `packages/<name>/` is a change of that
//   package.
//
// Then the tiers, after `just check`, which always runs:
//
// - the tests: the test files of each changed package, and of each package
//   that the change reaches through the packages' manifests (their
//   `workspace:*` dependencies), directly or not. A package that names a
//   reached package in its `dependencies` (or `peerDependencies`,
//   `optionalDependencies`) is reached, whole: its own code may change.
//   One that names it only in its `devDependencies` is reached in its tests
//   only, and reaches no further: `tools/graph.ts` holds that a file that
//   is not a test imports no development package. The exception: a reached
//   package that exports a test's file (`@everchat/local/testing`) reaches
//   the tests of each package that names it, since only a test may import
//   such a file (`tools/graph.ts`, the rule "manifest"). Also each test
//   file of `tools/` that imports a reached package (by graph.ts's parser,
//   through the files of `tools/` that it imports).
// - test-build: when `packages/local` is reached: a change of `local`, of
//   a package that it imports (`codemode`, ...), or of their manifests. A
//   change of the build itself (the `justfile`) or of the dependencies
//   (`bun.lock`, the root `package.json`) runs `just full`.
// - the MariaDB tier (`just test-mariadb`, with its guards): when a path
//   of `packages/mariadb/`, `packages/sqlite/`, `schema/`, or the core's
//   store changes. The core's store: `packages/core/src/store.ts`, and the
//   files of the core that it imports, directly or not.
//
// Each tier runs by its own recipe (`just check`, `just test <dirs>`,
// `just test-build`, `just test-mariadb`, `just full`), so that it has the
// recipe's flags and guards, and a later change of them applies here too.
// The tiers run in that order, and the first that fails ends the run with
// its code: the code is 0 only when each one passed.
//
// The script prints one scope line first, `land: ...`: what it runs and
// why. It is a tool, not EverChat: it writes to the standard output.

import * as fs from "node:fs"
import * as path from "node:path"
import { imports } from "./graph.ts"

// A package of the workspace, as the planner needs it.
export interface Member {
  // Its name, `@everchat/core`.
  readonly name: string
  // Its directory's name under `packages/`: `core`.
  readonly dir: string
  // The workspace packages that its `dependencies`, `peerDependencies` or
  // `optionalDependencies` name.
  readonly dependencies: ReadonlyArray<string>
  // The workspace packages that its `devDependencies` name.
  readonly devDependencies: ReadonlyArray<string>
  // Whether an entry of its `exports` is a test's file.
  readonly testExports: boolean
}

// What the planner knows of the tree.
export interface Tree {
  readonly members: ReadonlyArray<Member>
  // The core's store: paths from the root.
  readonly store: ReadonlyArray<string>
  // The test files of `tools/`, each with the workspace packages that it
  // imports.
  readonly tools: ReadonlyArray<{ readonly file: string; readonly imports: ReadonlyArray<string> }>
}

// What to run: one recipe call for each step, its name and its arguments.
export interface Scope {
  readonly line: string
  readonly steps: ReadonlyArray<ReadonlyArray<string>>
}

const FULL_AT_ROOT = new Set(["package.json", "bun.lock", "bunfig.toml", "justfile"])
const MARIADB_TIER = new Set(["mariadb", "sqlite"])
const SCHEMA_PAGE = "docs/schema.html"
const PAGE_READERS = ["sqlite", "mariadb"]

type Verdict =
  | { readonly kind: "full"; readonly reason: string }
  | { readonly kind: "docs" }
  | { readonly kind: "package"; readonly dir: string; readonly tier: boolean }
  | { readonly kind: "read"; readonly dirs: ReadonlyArray<string> }

// The rule of one changed path (a path from the root, with "/").
const classify = (file: string, tree: Tree): Verdict => {
  const parts = file.split("/")
  const top = parts[0]!
  if (parts.length === 1) {
    if (FULL_AT_ROOT.has(file) || /^tsconfig.*\.json$/.test(file)) return { kind: "full", reason: file + " changed" }
    if (file.endsWith(".md") || file === "LICENSE") return { kind: "docs" }
    return { kind: "full", reason: file + " is in no known place" }
  }
  if (top === "tools") return file.endsWith(".md") ? { kind: "docs" } : { kind: "full", reason: file + " changed (tools/)" }
  if (top === "schema") return { kind: "package", dir: "mariadb", tier: true }
  if (file === SCHEMA_PAGE) return { kind: "read", dirs: PAGE_READERS }
  if (top === "docs") return { kind: "docs" }
  if (top === "packages") {
    const dir = parts[1]!
    if (parts.length < 3 || !tree.members.some((one) => one.dir === dir)) return { kind: "full", reason: file + " is in no package of the workspace" }
    if (parts.length === 3 && parts[2] === "AGENTS.md") return { kind: "docs" }
    return { kind: "package", dir, tier: MARIADB_TIER.has(dir) || tree.store.includes(file) }
  }
  if (file.endsWith(".md")) return { kind: "docs" }
  return { kind: "full", reason: file + " is in no known place" }
}

const sorted = (set: Iterable<string>) => [...set].sort()

// The scope of a change: the changed paths, from the root.
export const scope = (paths: ReadonlyArray<string>, tree: Tree): Scope => {
  const verdicts = paths.map((file) => ({ file, verdict: classify(file, tree) }))
  const full = verdicts.find((one) => one.verdict.kind === "full")
  if (full !== undefined && full.verdict.kind === "full") return { line: "land: full: " + full.verdict.reason, steps: [["full"]] }

  const changed = new Set<string>()
  const read = new Set<string>()
  const tier: Array<string> = []
  for (const { file, verdict } of verdicts) {
    if (verdict.kind === "package") {
      changed.add(verdict.dir)
      if (verdict.tier) tier.push(file)
    } else if (verdict.kind === "read") for (const dir of verdict.dirs) read.add(dir)
  }
  if (changed.size === 0 && read.size === 0) {
    return { line: "land: check only: " + (paths.length === 0 ? "no change" : "docs only"), steps: [["check"]] }
  }

  // The reach: `whole`, a package whose own code may change; `tests`, one
  // whose tests only may.
  const byName = new Map(tree.members.map((one) => [one.name, one]))
  const dirOf = (name: string) => byName.get(name)!.dir
  const memberOf = (dir: string) => tree.members.find((one) => one.dir === dir)!
  const whole = new Set(changed)
  const tests = new Set<string>()
  for (let grew = true; grew;) {
    grew = false
    const add = (set: Set<string>, dir: string) => {
      if (!set.has(dir)) {
        set.add(dir)
        grew = true
      }
    }
    for (const one of tree.members) {
      const names = (list: ReadonlyArray<string>) => list.filter((name) => byName.has(name)).map(dirOf)
      if (names(one.dependencies).some((dir) => whole.has(dir))) add(whole, one.dir)
      if (names(one.devDependencies).some((dir) => whole.has(dir))) add(tests, one.dir)
      const all = [...names(one.dependencies), ...names(one.devDependencies)]
      if (all.some((dir) => (whole.has(dir) || tests.has(dir)) && memberOf(dir).testExports)) add(tests, one.dir)
    }
  }
  const reached = new Set([...whole, ...tests])
  const importers = sorted([...reached].filter((dir) => !changed.has(dir)))
  const toolTests = tree.tools.filter((one) => one.imports.some((name) => byName.has(name) && reached.has(dirOf(name)))).map((one) => one.file).sort()
  const build = reached.has("local")

  // The packages whose tests read the schema's page run too; they reach no
  // other package, nor a test of `tools/`.
  const targets = [...sorted(new Set([...reached, ...read])).map((dir) => "packages/" + dir + "/"), ...toolTests]
  const steps: Array<ReadonlyArray<string>> = [["check"], ["test", ...targets]]
  if (build) steps.push(["test-build"])
  if (tier.length > 0) steps.push(["test-mariadb"])

  const why = [
    ...(changed.size > 0 ? ["changed " + sorted(changed).join(" ")] : []),
    ...(read.size > 0 ? ["tests that read " + SCHEMA_PAGE + ": " + sorted(read).join(" ")] : []),
    ...(importers.length > 0 ? ["importers " + importers.join(" ")] : []),
    ...(toolTests.length > 0 ? ["tools " + toolTests.join(" ")] : [])
  ]
  const tiers = [
    "check",
    "test (" + why.join("; ") + ")",
    ...(build ? ["test-build (local reached)"] : []),
    ...(tier.length > 0 ? ["test-mariadb (" + tier[0] + (tier.length > 1 ? " and " + (tier.length - 1) + " more" : "") + ")"] : [])
  ]
  return { line: "land: " + tiers.join(", "), steps }
}

// What the planner knows, read from the tree at `root`.

const isMap = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const keys = (value: unknown) => (isMap(value) ? Object.keys(value) : [])
const nameOf = (specifier: string) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/")
const isTestFile = (file: string) => file.endsWith(".test.ts") || /(^|\/)tests\//.test(file)

export const members = (root: string): Array<Member> => {
  const base = path.join(root, "packages")
  const found = fs.readdirSync(base).sort()
    .filter((dir) => fs.existsSync(path.join(base, dir, "package.json")))
    .map((dir) => ({ dir, manifest: JSON.parse(fs.readFileSync(path.join(base, dir, "package.json"), "utf8")) as Record<string, unknown> }))
  const names = new Set(found.map((one) => one.manifest.name as string))
  const workspace = (field: unknown) => keys(field).filter((name) => names.has(name))
  return found.map(({ dir, manifest }) => {
    const exports = manifest.exports
    const targets = typeof exports === "string" ? [exports] : isMap(exports) ? Object.values(exports).filter((one): one is string => typeof one === "string") : []
    return {
      name: manifest.name as string,
      dir,
      dependencies: [...workspace(manifest.dependencies), ...workspace(manifest.peerDependencies), ...workspace(manifest.optionalDependencies)],
      devDependencies: workspace(manifest.devDependencies),
      testExports: targets.some((target) => isTestFile(path.posix.normalize(target)))
    }
  })
}

// The `.ts` files that `file` reaches through relative imports, under
// `within` (paths from the root), and the bare specifiers' packages that
// they import. Bun's parser, by graph.ts, reads the imports.
export const reach = (root: string, file: string, within: string): { files: Array<string>; packages: Array<string> } => {
  const files = new Set<string>()
  const packages = new Set<string>()
  const queue = [file]
  while (queue.length > 0) {
    const at = queue.shift()!
    if (files.has(at) || !at.startsWith(within) || !at.endsWith(".ts")) continue
    const full = path.join(root, at)
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue
    files.add(at)
    for (const one of imports(fs.readFileSync(full, "utf8"))) {
      if (one.specifier.startsWith(".")) queue.push(path.posix.join(path.posix.dirname(at), one.specifier))
      else if (!one.specifier.includes(":")) packages.add(nameOf(one.specifier))
    }
  }
  return { files: sorted(files), packages: sorted(packages) }
}

export const read = (root: string): Tree => {
  const store = "packages/core/src/store.ts"
  const toolFiles = (fs.readdirSync(path.join(root, "tools"), { recursive: true }) as Array<string>)
    .map((one) => "tools/" + one.split(path.sep).join("/"))
    .filter((one) => one.endsWith(".test.ts"))
    .sort()
  return {
    members: members(root),
    store: sorted(new Set([store, ...reach(root, store, "packages/core/").files])),
    tools: toolFiles.map((file) => ({ file, imports: reach(root, file, "tools/").packages }))
  }
}

// The changed paths since `base`, with the work tree's own.
const git = (root: string, args: ReadonlyArray<string>): Array<string> => {
  const done = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" })
  if (done.exitCode !== 0) {
    console.error("land: git " + args.join(" ") + " failed:\n" + done.stderr.toString().trimEnd())
    process.exit(2)
  }
  return done.stdout.toString().split("\0").filter((one) => one !== "")
}

export const changes = (root: string, base: string): Array<string> =>
  sorted(new Set([
    ...git(root, ["diff", "--name-only", "--no-renames", "-z", base + "...HEAD", "--"]),
    ...git(root, ["diff", "--name-only", "--no-renames", "-z", "HEAD", "--"]),
    ...git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--full-name", "--", "."])
  ]))

// `<base>` or `--base <base>`, else `main`.
export const baseOf = (args: ReadonlyArray<string>): string | null => {
  if (args.length === 0) return "main"
  if (args.length === 1 && !args[0]!.startsWith("-")) return args[0]!
  if (args.length === 2 && args[0] === "--base" && args[1] !== "") return args[1]!
  if (args.length === 1 && args[0]!.startsWith("--base=") && args[0]!.length > 7) return args[0]!.slice(7)
  return null
}

if (import.meta.main) {
  const [just, justfile, ...rest] = process.argv.slice(2)
  const base = baseOf(rest)
  if (just === undefined || justfile === undefined || base === null) {
    console.error("land: usage: just land [<base> | --base <base>]")
    process.exit(2)
  }
  const root = path.dirname(path.resolve(justfile))
  const plan = scope(changes(root, base), read(root))
  console.log(plan.line)
  const start = Date.now()
  for (const step of plan.steps) {
    const done = Bun.spawnSync([just, "--justfile", justfile, "--working-directory", root, ...step], { cwd: root, stdio: ["inherit", "inherit", "inherit"] })
    const code = done.exitCode ?? 1
    if (code !== 0) {
      console.error("land: " + step[0] + " failed (code " + code + "), after " + Math.round((Date.now() - start) / 1000) + " s")
      process.exit(code)
    }
  }
  console.log("land: passed, in " + Math.round((Date.now() - start) / 1000) + " s")
}
