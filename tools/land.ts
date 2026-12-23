// Land
// ====
// The landing check: `just land <base>` (or `just land --base <commit>`;
// with no base, `main`). It runs only what the change since the base can
// break, so that a change to one package lands in minutes and not in the
// whole `just full`. The recipe is a thin wrapper of this script: `bun
// tools/land.ts <just> <justfile> [<base> | --base <base>]`.
//
// The change: the paths of `git diff --name-only <base>...HEAD`, of the
// index against HEAD (`git diff --cached`), of the work tree against the
// index (`git diff`), and the untracked files that git does not ignore. A
// rename counts as its two paths. The index and the work tree are two
// diffs, not one against HEAD: an edit that is staged and then undone in
// the work tree only is in no diff against HEAD, and yet it is a change.
//
// A symlink anywhere in the tree runs `just full` ("full: a symlink in
// the tree (<the first path>)"), whatever changed: a tracked one (mode
// 120000 in `git ls-files -s`), or a path of the change that is a symlink
// on disk (an untracked one). The script does not follow links: the store's
// walk and the reach read a link's path, not the file it points to, and so
// would miss a change of that file.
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
// - `docs/deploy.md`: the tests of `packages/host` read it (its example of
//   the config, its order of the tables), so it runs that package's test
//   files, in the same way.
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
//   the tests of each package that names it, in any of these fields, since
//   only a test may import such a file (`tools/graph.ts`, the rule
//   "manifest"). Each reached package runs all its test files. Also each
//   test file of `tools/` that imports a reached package, directly or
//   through the files of `tools/` that it imports (by graph.ts's parser);
//   when the walk meets a file that it cannot read, or a relative import of
//   no file, the test file runs whenever a package is reached. A test file
//   of `tools/` whose path the recipe would split (a space, a sign) runs as
//   `tools/`, the directory.
// - test-build: when `packages/local` is reached: a change of `local`, of
//   a package that it imports (`codemode`, `stack`, ...), or of their
//   manifests. No package that `local` imports imports `mariadb` or
//   `host`, so a change of either does not reach it. A
//   change of the build itself (the `justfile`) or of the dependencies
//   (`bun.lock`, the root `package.json`) runs `just full`.
// - the MariaDB tier (`just test-mariadb`, with its guards): when a path
//   of `packages/mariadb/`, `packages/sqlite/`, `schema/`, or the core's
//   store changes. The core's store: the core's `package.json`, the file of
//   its entry `./store`, and the files of the core that it imports,
//   directly or not: by a relative path, or by an entry of the core
//   (`@everchat/core/storepart`), which the walk follows to its file. With
//   no such entry, or an import that the walk cannot follow (a file it
//   cannot read, a relative path to no file, an entry that the core's
//   exports lack), each path of the core is the store's.
// - the hosted entry, end to end (`just alone`, with `HOSTED_FILE`,
//   packages/host/tests/hosted.test.ts): when `packages/host` is reached
//   whole (a change of the entry, or of a package that it imports:
//   `server`, `mariadb`, `aws`, `openai`, `stack` (the stack of a host's chat),
//   `codemode`, the core) and the MariaDB tier does not run; that tier runs the file too (`mariadb_more`
//   of the `justfile`). The file needs a MariaDB server, so the unit tier
//   only skips it.
//
// Each tier runs by its own recipe (`just check`, `just test <paths>`,
// `just test-build`, `just test-mariadb`, `just alone <file>`, `just full`),
// so that it has the recipe's flags and guards, and a later change of them
// applies here too.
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
  // Its `exports` whose target is a string: each entry (".", "./testing")
  // and its file, a path from the root.
  readonly exports: Readonly<Record<string, string>>
}

// A `.ts` file of a package or of `tools/`: its path from the root, and the
// specifiers that it imports, or null when it could not be read.
export interface Source {
  readonly file: string
  readonly imports: ReadonlyArray<string> | null
}

// What the planner knows of the tree.
export interface Tree {
  readonly members: ReadonlyArray<Member>
  readonly files: ReadonlyArray<Source>
  // The symlinks of the tree: paths from the root, in order.
  readonly links: ReadonlyArray<string>
}

// What to run: one recipe call for each step, its name and its arguments.
export interface Scope {
  readonly line: string
  readonly steps: ReadonlyArray<ReadonlyArray<string>>
}

const FULL_AT_ROOT = new Set(["package.json", "bun.lock", "bunfig.toml", "justfile"])
const MARIADB_TIER = new Set(["mariadb", "sqlite"])
// The hosted entry's package, and its file of the MariaDB tier.
const HOST = "host"
export const HOSTED_FILE = "packages/host/tests/hosted.test.ts"
// The pages that tests read, and the packages of those tests.
const PAGES: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["docs/schema.html", ["sqlite", "mariadb"]],
  ["docs/deploy.md", ["host"]]
])
const CORE = "core"
// The kinds of file that a module imports as text, not as code.
const NOT_CODE = [".html", ".txt", ".md", ".json"]

const sorted = (set: Iterable<string>) => [...set].sort()
const nameOf = (specifier: string) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/")
// A test's file, as tools/graph.ts says: a `*.test.ts` file, or a file
// under a package's `tests/`.
const isTestPath = (file: string) => file.endsWith(".test.ts") || /^packages\/[^/]+\/tests\//.test(file)

// Where a relative import of `from` leads: a file of the tree, null for a
// file of text (no code), or undefined for no file that the planner knows.
const relative = (byFile: ReadonlyMap<string, Source>, from: string, specifier: string): string | null | undefined => {
  const target = path.posix.join(path.posix.dirname(from), specifier)
  if (byFile.has(target)) return target
  return NOT_CODE.some((kind) => target.endsWith(kind)) ? null : undefined
}

// The core's store: paths from the root, or the core's directory, with
// "/", when the walk cannot follow the store.
export const storeOf = (tree: Tree): Array<string> => {
  const all = ["packages/" + CORE + "/"]
  const core = tree.members.find((one) => one.dir === CORE)
  const entry = core?.exports["./store"]
  if (core === undefined || entry === undefined) return all
  const byFile = new Map(tree.files.map((one) => [one.file, one]))
  const found = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const at = queue.shift()!
    if (found.has(at)) continue
    found.add(at)
    const source = byFile.get(at)
    if (source === undefined || source.imports === null) return all
    for (const specifier of source.imports) {
      let target: string | null | undefined = null
      if (specifier.startsWith(".")) target = relative(byFile, at, specifier)
      else if (nameOf(specifier) === core.name) target = core.exports[specifier === core.name ? "." : "." + specifier.slice(core.name.length)]
      if (target === undefined) return all
      if (target !== null) queue.push(target)
    }
  }
  return sorted(new Set(["packages/" + CORE + "/package.json", ...found]))
}

type Verdict =
  | { readonly kind: "full"; readonly reason: string }
  | { readonly kind: "docs" }
  | { readonly kind: "package"; readonly dir: string; readonly tier: boolean }
  | { readonly kind: "read"; readonly dirs: ReadonlyArray<string> }

// The rule of one changed path (a path from the root, with "/").
const classify = (file: string, tree: Tree, store: ReadonlyArray<string>): Verdict => {
  const parts = file.split("/")
  const top = parts[0]!
  if (parts.length === 1) {
    if (FULL_AT_ROOT.has(file) || /^tsconfig.*\.json$/.test(file)) return { kind: "full", reason: file + " changed" }
    if (file.endsWith(".md") || file === "LICENSE") return { kind: "docs" }
    return { kind: "full", reason: file + " is in no known place" }
  }
  if (top === "tools") return file.endsWith(".md") ? { kind: "docs" } : { kind: "full", reason: file + " changed (tools/)" }
  if (top === "schema") return { kind: "package", dir: "mariadb", tier: true }
  const readers = PAGES.get(file)
  if (readers !== undefined) return { kind: "read", dirs: readers }
  if (top === "docs") return { kind: "docs" }
  if (top === "packages") {
    const dir = parts[1]!
    if (parts.length < 3 || !tree.members.some((one) => one.dir === dir)) return { kind: "full", reason: file + " is in no package of the workspace" }
    if (parts.length === 3 && parts[2] === "AGENTS.md") return { kind: "docs" }
    const inStore = store.some((one) => (one.endsWith("/") ? file.startsWith(one) : file === one))
    return { kind: "package", dir, tier: MARIADB_TIER.has(dir) || inStore }
  }
  if (file.endsWith(".md")) return { kind: "docs" }
  return { kind: "full", reason: file + " is in no known place" }
}

// The scope of a change: the changed paths, from the root.
export const scope = (paths: ReadonlyArray<string>, tree: Tree): Scope => {
  if (tree.links.length > 0) return { line: "land: full: a symlink in the tree (" + tree.links[0] + ")", steps: [["full"]] }
  const store = storeOf(tree)
  const verdicts = paths.map((file) => ({ file, verdict: classify(file, tree, store) }))
  const full = verdicts.find((one) => one.verdict.kind === "full")
  if (full !== undefined && full.verdict.kind === "full") return { line: "land: full: " + full.verdict.reason, steps: [["full"]] }

  const changed = new Set<string>()
  const read = new Set<string>()
  const pages: Array<string> = []
  const tier: Array<string> = []
  for (const { file, verdict } of verdicts) {
    if (verdict.kind === "package") {
      changed.add(verdict.dir)
      if (verdict.tier) tier.push(file)
    } else if (verdict.kind === "read") {
      pages.push(file)
      for (const dir of verdict.dirs) read.add(dir)
    }
  }
  if (changed.size === 0 && read.size === 0) {
    return { line: "land: check only: " + (paths.length === 0 ? "no change" : "docs only"), steps: [["check"]] }
  }

  // The reach: `whole`, a package whose own code may change; `tests`, one
  // whose tests only may.
  const byName = new Map(tree.members.map((one) => [one.name, one]))
  const dirsOf = (names: ReadonlyArray<string>) => names.flatMap((name) => byName.get(name)?.dir ?? [])
  const exportsTests = (dir: string) => Object.values(tree.members.find((one) => one.dir === dir)?.exports ?? {}).some(isTestPath)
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
      const dependencies = dirsOf(one.dependencies)
      const named = [...dependencies, ...dirsOf(one.devDependencies)]
      if (dependencies.some((dir) => whole.has(dir))) add(whole, one.dir)
      if (named.some((dir) => whole.has(dir))) add(tests, one.dir)
      if (named.some((dir) => (whole.has(dir) || tests.has(dir)) && exportsTests(dir))) add(tests, one.dir)
    }
  }
  const reached = new Set([...whole, ...tests])

  // The test files of `tools/` that import a reached package.
  const toolTests = toolsOf(tree)
    .filter((one) => (one.imports === "all" ? reached.size > 0 : one.imports.some((dir) => reached.has(dir))))
    .map((one) => one.file)
  // The recipe `test` passes its arguments to Bun split at the spaces: a
  // path with a sign other than a letter, a digit, ".", "_", "-" or "/"
  // runs as its directory, `tools/`.
  const plain = (file: string) => /^[A-Za-z0-9._\/-]+$/.test(file)
  const toolTargets = toolTests.every(plain) ? toolTests.map((file) => "./" + file) : ["tools/"]

  const build = reached.has("local")
  const targets = [...sorted(new Set([...reached, ...read])).map((dir) => "packages/" + dir + "/"), ...toolTargets]
  const steps: Array<ReadonlyArray<string>> = [["check"], ["test", ...targets]]
  if (build) steps.push(["test-build"])
  if (tier.length > 0) steps.push(["test-mariadb"])
  const hosted = tier.length === 0 && whole.has(HOST)
  if (hosted) steps.push(["alone", HOSTED_FILE])

  const importers = sorted([...reached].filter((dir) => !changed.has(dir)))
  const why = [
    ...(changed.size > 0 ? ["changed " + sorted(changed).join(" ")] : []),
    ...(read.size > 0 ? ["tests that read " + sorted(pages).join(" and ") + ": " + sorted(read).join(" ")] : []),
    ...(importers.length > 0 ? ["importers " + importers.join(" ")] : []),
    ...(toolTests.length > 0 ? ["tools " + toolTests.join(" ")] : [])
  ]
  const tiers = [
    "check",
    "test (" + why.join("; ") + ")",
    ...(build ? ["test-build (local reached)"] : []),
    ...(tier.length > 0 ? ["test-mariadb (" + tier[0] + (tier.length > 1 ? " and " + (tier.length - 1) + " more" : "") + ")"] : []),
    ...(hosted ? ["alone " + HOSTED_FILE + " (host reached)"] : [])
  ]
  return { line: "land: " + tiers.join(", "), steps }
}

// The test files of `tools/`, each with the packages (their directories'
// names) that it imports,
// directly or through the files of `tools/`: "all" when the walk meets a
// file that it cannot read, or a relative import of no file.
const toolsOf = (tree: Tree): Array<{ readonly file: string; readonly imports: ReadonlyArray<string> | "all" }> => {
  const byFile = new Map(tree.files.map((one) => [one.file, one]))
  const walk = (file: string): ReadonlyArray<string> | "all" => {
    const packages = new Set<string>()
    const seen = new Set<string>()
    const queue = [file]
    while (queue.length > 0) {
      const at = queue.shift()!
      if (seen.has(at)) continue
      seen.add(at)
      const source = byFile.get(at)
      if (source === undefined || source.imports === null) return "all"
      for (const specifier of source.imports) {
        if (specifier.startsWith(".")) {
          const target = relative(byFile, at, specifier)
          if (target === undefined) return "all"
          if (target !== null && target.startsWith("tools/")) queue.push(target)
          else if (target !== null && target.startsWith("packages/")) packages.add(target.split("/")[1]!)
        } else if (!specifier.includes(":")) {
          const member = tree.members.find((one) => one.name === nameOf(specifier))
          if (member !== undefined) packages.add(member.dir)
        }
      }
    }
    return sorted(packages)
  }
  return tree.files.filter((one) => one.file.startsWith("tools/") && one.file.endsWith(".test.ts")).map((one) => ({ file: one.file, imports: walk(one.file) })).sort((x, y) => (x.file < y.file ? -1 : 1))
}

// What the planner knows, read from the tree at `root`.

const isMap = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const keys = (value: unknown) => (isMap(value) ? Object.keys(value) : [])

export const members = (root: string): Array<Member> => {
  const base = path.join(root, "packages")
  const found = fs.readdirSync(base).sort()
    .filter((dir) => fs.existsSync(path.join(base, dir, "package.json")))
    .map((dir) => ({ dir, manifest: JSON.parse(fs.readFileSync(path.join(base, dir, "package.json"), "utf8")) as Record<string, unknown> }))
  const names = new Set(found.map((one) => one.manifest.name as string))
  const workspace = (field: unknown) => keys(field).filter((name) => names.has(name))
  return found.map(({ dir, manifest }) => {
    const given = manifest.exports
    const entries: Array<[string, unknown]> = typeof given === "string" ? [[".", given]] : isMap(given) ? Object.entries(given) : []
    const exports: Record<string, string> = {}
    for (const [entry, target] of entries) {
      if (typeof target === "string") exports[entry] = path.posix.join("packages", dir, target)
    }
    return {
      name: manifest.name as string,
      dir,
      dependencies: [...workspace(manifest.dependencies), ...workspace(manifest.peerDependencies), ...workspace(manifest.optionalDependencies)],
      devDependencies: workspace(manifest.devDependencies),
      exports
    }
  })
}

// The `.ts` files under `dir` (a path from the root), but `node_modules`.
const tsFiles = (root: string, dir: string): Array<string> => {
  const found: Array<string> = []
  const walk = (at: string) => {
    for (const entry of fs.readdirSync(path.join(root, at), { withFileTypes: true })) {
      const file = at + "/" + entry.name
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(file)
      } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) found.push(file)
    }
  }
  walk(dir)
  return found.sort()
}

const sourceOf = (root: string, file: string): Source => {
  try {
    return { file, imports: imports(fs.readFileSync(path.join(root, file), "utf8")).map((one) => one.specifier) }
  } catch {
    return { file, imports: null }
  }
}

// `paths`: the change, whose paths the symlinks' search looks at on disk.
export const read = (root: string, paths: ReadonlyArray<string> = []): Tree => {
  const all = members(root)
  const files = [...all.flatMap((one) => tsFiles(root, "packages/" + one.dir)), ...tsFiles(root, "tools")]
  return { members: all, files: files.map((file) => sourceOf(root, file)), links: links(root, paths) }
}

// The symlinks of the tree: the tracked ones (mode 120000), and the paths
// of the change that are symlinks on disk.
export const links = (root: string, paths: ReadonlyArray<string>): Array<string> => {
  const tracked = git(root, ["ls-files", "-s", "-z", "--full-name", "--", "."])
    .filter((line) => line.startsWith("120000 "))
    .map((line) => line.slice(line.indexOf("\t") + 1))
  const isLink = (file: string) => {
    try {
      return fs.lstatSync(path.join(root, file)).isSymbolicLink()
    } catch {
      return false
    }
  }
  return sorted(new Set([...tracked, ...paths.filter(isLink)]))
}

// The changed paths since `base`, with the index's and the work tree's own.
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
    ...git(root, ["diff", "--cached", "--name-only", "--no-renames", "-z", "--"]),
    ...git(root, ["diff", "--name-only", "--no-renames", "-z", "--"]),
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
  const paths = changes(root, base)
  const plan = scope(paths, read(root, paths))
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
