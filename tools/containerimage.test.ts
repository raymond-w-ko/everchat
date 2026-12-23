// Tests of the container image of the hosted entry (`Dockerfile`,
// `.dockerignore`), with no Docker: what may get into the image, and the
// few lines of the `Dockerfile` that a deployment counts on. The image
// itself is built by `just container-image`, by hand.
//
// What gets in is decided by `.dockerignore`: a package that the entry
// starts to import, and that is not let in, would break the image and no
// other check; and a file that nobody meant to give out (`.env`) must stay
// out. So the files of the tree that are let in are compared, as one list,
// with those that the entry needs.

import { expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { TABLES } from "@everchat/mariadb/tables"

const ROOT = path.join(import.meta.dir, "..")
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8")
const manifest = (dir: string) => JSON.parse(read(`packages/${dir}/package.json`)) as { name: string; dependencies?: Record<string, string> }

// Whether Docker sends `file` to the build: the last pattern that matches
// it, or a directory that it is in, decides (`!` lets in).
const rules = read(".dockerignore").split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"))
  .map((line) => ({ lets: line.startsWith("!"), glob: new Bun.Glob(line.replace(/^!/, "")) }))
const letIn = (file: string): boolean => {
  const parts = file.split("/")
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join("/"))
  return rules.reduce((is, rule) => (paths.some((one) => rule.glob.match(one)) ? rule.lets : is), true)
}

// The tree's files, as git has them, and new ones.
const tree = Bun.spawnSync(["git", "ls-files", "-co", "--exclude-standard"], { cwd: ROOT }).stdout.toString().trim().split("\n")
  .filter((file) => fs.existsSync(path.join(ROOT, file)))

test("the image holds what the entry needs and nothing else of the tree: the manifests and the lock file, the sources of the entry's package and of each one that it depends on, less their tests, and the schema's files", () => {
  const dirs = fs.readdirSync(path.join(ROOT, "packages")).filter((dir) => fs.existsSync(path.join(ROOT, "packages", dir, "package.json")))
  const byName = new Map(dirs.map((dir) => [manifest(dir).name, dir]))
  const needed = new Set(["host"])
  for (const dir of needed) {
    for (const name of Object.keys(manifest(dir).dependencies ?? {})) if (byName.has(name)) needed.add(byName.get(name)!)
  }
  const want = [
    "LICENSE",
    "bun.lock",
    "package.json",
    ...dirs.map((dir) => `packages/${dir}/package.json`),
    ...tree.filter((file) => [...needed].some((dir) => file.startsWith(`packages/${dir}/src/`)) && !file.endsWith(".test.ts")),
    ...TABLES.map((table) => `schema/mariadb/everchat/${table}.sql`)
  ]
  expect(want).toContain("packages/host/src/main.ts")
  expect(tree.filter(letIn).sort()).toEqual(want.sort())
})

test("no secret, no history and no installed package gets in, wherever it is", () => {
  const out = [".env", ".env.local", "packages/host/.env", "packages/host/src/.env", "schema/mariadb/everchat/.env", ".git/config", ".git", "ref/src/server.ts", "tasks/notes.md", "node_modules/effect/package.json", "packages/host/node_modules/effect/package.json", "packages/host/src/node_modules/x.ts", "everchat", "config.json", "packages/host/src/main.test.ts"]
  expect(out.filter(letIn)).toEqual([])
})

test("the Dockerfile: one base, Bun by its exact version and its digest; the packages of the lock file with no development package; a user that is not root; the entry as process 1, with no shell before it", () => {
  const lines = read("Dockerfile").split("\n").filter((line) => /^[A-Z]+ /.test(line))
  const of = (word: string) => lines.filter((line) => line.startsWith(word + " ")).map((line) => line.slice(word.length + 1))
  const [base, ...stages] = of("FROM")
  expect(base).toMatch(/^oven\/bun:\d+\.\d+\.\d+-slim@sha256:[0-9a-f]{64} AS bun$/)
  for (const stage of stages) expect(stage).toMatch(/^bun( AS \w+)?$/)
  expect(of("RUN")).toEqual(["bun install --frozen-lockfile --production --filter @everchat/host"])
  expect(of("USER").at(-1)).toMatch(/^[1-9]\d*:[1-9]\d*$/)
  const [program, entry, ...more] = JSON.parse(of("ENTRYPOINT").at(-1)!) as Array<string>
  expect([program, letIn(entry!), more]).toEqual(["bun", true, []])
})
