// Tests of the recipes that run Bun in the run's scratch (the justfile's
// `test` and `full`, with tools/scratch.sh): a SIGTERM to the recipe's top
// process, `just` alone, and a SIGINT to its process group (Ctrl+C), each
// end each Bun that the run started, and the shells remove their
// scratches; and the variables `workers` and
// `test_timeout` that the command line gives reach the recipes that `full`
// starts. Each case runs the real justfile with stand-ins on the PATH:
// `bun`, which for `bun test` says its pid, its parent's, its TMPDIR and
// its arguments on a FIFO of the case and then sleeps, and does nothing
// for any other call (the types' check, the build); `bunx`, which does
// nothing; and `nix` and `uname`, which pass the guards of the MariaDB
// tier. The case reads the FIFO, so it waits on no clock; the scratches
// are made in a directory of the case (`EVERCHAT_SCRATCH_SHM`).

import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const ROOT = path.join(import.meta.dir, "..")
const JUSTFILE = path.join(ROOT, "justfile")
const JUST = Bun.which("just")
const SH = Bun.which("sh")!

// A new directory of the case.
const place = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), name + "-"))

// The stand-ins, in a new directory, and the FIFO that `bun test` writes.
const standIns = () => {
  const bin = place("bin")
  const fifo = path.join(place("fifo"), "started")
  Bun.spawnSync(["mkfifo", fifo])
  const write = (name: string, body: string) => {
    fs.writeFileSync(path.join(bin, name), "#!/bin/sh\n" + body)
    fs.chmodSync(path.join(bin, name), 0o755)
  }
  write("bun", `[ "$1" = test ] || exit 0\nprintf '%s|%s|%s|%s\\n' "$$" "$PPID" "$TMPDIR" "$*" > '${fifo}'\nexec sleep 1000\n`)
  write("bunx", "exit 0\n")
  write("nix", "exit 0\n")
  write("uname", `case "$1" in -m) echo x86_64 ;; -s) echo Linux ;; esac\n`)
  // The FIFO, opened to read and to write, so that it has no end between
  // two writers.
  const reader = Bun.spawn([SH, "-c", 'exec cat <> "$1"', "_", fifo], { stdout: "pipe" })
  return { bin, reader }
}

// The first `count` lines of a stream, as soon as they come.
const lines = async (stream: ReadableStream<Uint8Array>, count: number) => {
  const reader = stream.getReader()
  let text = ""
  while (text.split("\n").length <= count) {
    const { value, done } = await reader.read()
    if (done) break
    text += new TextDecoder().decode(value)
  }
  reader.releaseLock()
  return text.split("\n").slice(0, count)
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// How a case stops the run: SIGTERM to `just` alone, which `just` passes
// to its recipe; or SIGINT to the run's process group, as Ctrl+C sends it
// (`just` runs in a group of its own). A SIGINT to `just` alone does not
// stop the run: `just` waits for its recipe, by its design.
type Stop = "SIGTERM to just" | "SIGINT to the group"

// Runs `just <args>` with the stand-ins, waits until `count` runs of
// `bun test` started, stops the run, and gives what each run said, what is
// left of them, and the code of `just`.
const stopped = async (args: ReadonlyArray<string>, count: number, stop: Stop) => {
  const { bin, reader } = standIns()
  const shm = place("shm")
  const env: Record<string, string | undefined> = { ...process.env, PATH: bin + ":" + process.env.PATH, EVERCHAT_SCRATCH_SHM: shm }
  delete env.EVERCHAT_TEST_WORKERS
  delete env.EVERCHAT_TEST_TIMEOUT
  const just = Bun.spawn([JUST!, "--justfile", JUSTFILE, "--working-directory", ROOT, ...args], { env, stdout: "ignore", stderr: "ignore", detached: true })
  try {
    const runs = (await lines(reader.stdout, count)).map((line) => {
      const [pid, parent, tmpdir, argv] = line.split("|")
      return { pid: Number(pid), parent: Number(parent), tmpdir: tmpdir!, argv: argv! }
    })
    expect(runs.every((run) => alive(run.pid) && fs.existsSync(run.tmpdir))).toBe(true)
    if (stop === "SIGTERM to just") just.kill("SIGTERM")
    else process.kill(-just.pid, "SIGINT")
    const code = await just.exited
    return {
      runs,
      code,
      left: runs.filter((run) => alive(run.pid) || alive(run.parent)),
      scratches: fs.readdirSync(shm)
    }
  } finally {
    // A case that failed leaves nothing: the run's group, all of it.
    try {
      process.kill(-just.pid, "SIGKILL")
    } catch {
      // The group is gone.
    }
    reader.kill()
  }
}

for (const stop of ["SIGTERM to just", "SIGINT to the group"] as const) {
  test.skipIf(JUST === null)(`just test: a ${stop} ends its Bun and its shell, and the scratch is removed; Bun had the default count of workers`, async () => {
    const { runs, code, left, scratches } = await stopped(["test"], 1, stop)
    expect(runs.map((run) => run.argv)).toEqual(["test --parallel=12 --timeout 20000"])
    expect(code).not.toBe(0)
    expect(left).toEqual([])
    expect(scratches).toEqual([])
  })

  test.skipIf(JUST === null)(`just workers=7 test_timeout=1234 full: the three tiers' Bun runs have the command line's values; a ${stop} ends each Bun and its shell, and the three scratches are removed`, async () => {
    const { runs, code, left, scratches } = await stopped(["workers=7", "test_timeout=1234", "full"], 3, stop)
    const argv = runs.map((run) => run.argv).sort()
    expect(argv).toEqual([
      "test --isolate --parallel=2 --timeout 1234 packages/mariadb",
      "test --parallel=7 --timeout 1234",
      "test --parallel=7 --timeout 1234 packages/local/tests/main.test.ts packages/local/tests/pipe.test.ts packages/local/tests/inspect.test.ts packages/local/tests/serve.test.ts"
    ])
    expect(new Set(runs.map((run) => run.tmpdir)).size).toBe(3)
    expect(code).not.toBe(0)
    expect(left).toEqual([])
    expect(scratches).toEqual([])
  })
}
