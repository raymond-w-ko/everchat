// Tests of the shell function, with real commands: its result, its three
// limits, a stop, and the processes that it must not leave behind.

import { expect, test } from "bun:test"
import { Effect, Fiber, Layer } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"
import { newFile, options, write } from "../tests/help.ts"
import { SECRETS } from "@everchat/core/variables"
import { SCANS, Shell, sweep, TAG, tagged } from "./shell.ts"
import { storeLayer } from "@everchat/sqlite/bun"
import { Store } from "@everchat/core/store"

const withShell = <A, E>(
  file: string,
  effect: Effect.Effect<A, E, Shell | Store>,
  over: { hard?: number; runTag?: string } = {}
) => {
  const store = storeLayer(file, options({ runTag: over.runTag ?? "tag-" + crypto.randomUUID() }))
  const shell = Shell.layer({ cwd: path.dirname(file), shell: "/bin/sh", hard: over.hard }).pipe(Layer.provideMerge(store))
  return Effect.runPromise(effect.pipe(Effect.provide(shell)))
}

const run = (command: string, seconds?: number) => Shell.use((shell) => shell.run(command, { seconds }))

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    // A process that was killed and not yet collected (Z), or that is dead
    // and being collected (X), still has an id.
    return !/\) [ZX] /.test(fs.readFileSync("/proc/" + pid + "/stat", "utf8"))
  } catch {
    return false
  }
}

const eventually = async (check: () => boolean) => {
  for (let k = 0; k < 400 && !check(); k++) {
    await Bun.sleep(5)
  }
  return check()
}

test("a command gives its output, stdout and stderr as one, then how it ended", async () => {
  const file = newFile()
  await withShell(file, Effect.gen(function*() {
    expect(yield* run("echo out; echo err >&2")).toMatch(/^out\nerr\n\(exit 0 in \d+\.\d s\)$/)
    expect(yield* run("true")).toMatch(/^\(exit 0 in \d+\.\d s\)$/)
    // A command that fails is a result, with its exit code.
    expect(yield* run("echo no; exit 3")).toMatch(/^no\n\(exit 3 in \d+\.\d s\)$/)
    expect(yield* run("kill -TERM $$")).toMatch(/^\(killed by SIGTERM in \d+\.\d s\)$/)
    // It runs in the work directory, with no stdin.
    expect(yield* run("pwd")).toStartWith(fs.realpathSync(path.dirname(file)) + "\n")
    expect(yield* run("cat; echo done")).toStartWith("done\n")
  }))
})

test("a character that comes in two reads stays whole", async () => {
  const file = newFile()
  await withShell(file, Effect.gen(function*() {
    expect(yield* run("printf 'a\\303'; sleep 0.1; printf '\\251b'")).toStartWith("aéb\n(exit 0")
  }))
})

test("a command gets no secret of EverChat's environment, the hosted entry's too, and it carries the run tag and every other variable", async () => {
  const file = newFile()
  // A tag of its own: the end of a launch kills every process of this user
  // that carries its tag, also another run's of this test.
  const tag = "the-tag-" + crypto.randomUUID()
  // The names as a person writes them, and the list: none is left out of it.
  const names = ["EVERCHAT_GATEWAY_KEY", "EVERCHAT_GATEWAY_URL", "EVERCHAT_HOST_SECRET", "EVERCHAT_MARIADB_PASSWORD", "EVERCHAT_MARIADB_USER", "EVERCHAT_PROVIDER_KEY"]
  expect([...SECRETS].sort()).toEqual(names)
  const before = names.map((name) => process.env[name])
  for (const name of names) process.env[name] = "secret of " + name
  process.env.EVERCHAT_SHELL_TEST = "kept"
  try {
    await withShell(file, Effect.gen(function*() {
      const out = yield* run("env")
      expect(names.filter((name) => out.includes(name))).toEqual([])
      expect(out).toContain(TAG + "=" + tag + "\n")
      expect(out).toContain("EVERCHAT_SHELL_TEST=kept\n")
      expect(out).toContain("PATH=")
    }), { runTag: tag })
  } finally {
    delete process.env.EVERCHAT_SHELL_TEST
    names.forEach((name, at) => {
      if (before[at] === undefined) delete process.env[name]
      else process.env[name] = before[at]
    })
  }
})

test("the time limit stops a command, and the result says how to give more time", async () => {
  const file = newFile()
  await withShell(file, Effect.gen(function*() {
    const started = performance.now()
    const out = yield* run("echo before; sleep 30; echo after", 0.2)
    expect(out).toBe("before\n(stopped after 0.2 s, the time limit: give more seconds as the second argument)")
    expect(performance.now() - started).toBeLessThan(5000)
  }))
})

test("the hard limit ends the output there and stops the command", async () => {
  const file = newFile()
  await withShell(file, Effect.gen(function*() {
    const started = performance.now()
    const out = yield* run("yes 0123456789")
    expect(out.endsWith("\n(stopped: the output passed 4096 bytes, the most that a call may give)")).toBe(true)
    expect(Buffer.byteLength(out.slice(0, out.lastIndexOf("\n(stopped")))).toBeLessThanOrEqual(4096)
    expect(out.length).toBeGreaterThan(4000)
    expect(performance.now() - started).toBeLessThan(5000)
  }), { hard: 4096 })
})

test("a stop kills the command and what it started, and the call's process group is told first", async () => {
  const file = newFile()
  const pidFile = path.join(path.dirname(file), "pid")
  let pgid = 0
  await withShell(file, Effect.gen(function*() {
    const shell = yield* Shell
    const fiber = yield* Effect.forkChild(
      shell.run("sleep 60 & echo $! > pid; wait", { started: (id) => Effect.sync(() => (pgid = id)) })
    )
    yield* Effect.promise(() => eventually(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() !== ""))
    const child = Number(fs.readFileSync(pidFile, "utf8"))
    expect(pgid).toBeGreaterThan(0)
    expect(alive(child)).toBe(true)
    yield* Fiber.interrupt(fiber)
    // The interrupt returns once the group is told: SIGKILL is sent, and each
    // process of the group dies when the system gets to it.
    expect(yield* Effect.promise(() => eventually(() => !alive(child) && !alive(pgid)))).toBe(true)
  }))
})

test("a background job with its own output file lives on while EverChat runs, and dies when it ends", async () => {
  const file = newFile()
  const pidFile = path.join(path.dirname(file), "pid")
  let child = 0
  await withShell(file, Effect.gen(function*() {
    // The call returns at once: nothing holds its output.
    const out = yield* run("sleep 60 > /dev/null 2>&1 & echo $! > pid; echo started")
    expect(out).toStartWith("started\n(exit 0")
    child = Number(fs.readFileSync(pidFile, "utf8"))
    expect(alive(child)).toBe(true)
  }))
  expect(await eventually(() => !alive(child))).toBe(true)
})

test("the end of the program kills a process that left its group, by its run tag", async () => {
  const file = newFile()
  const pidFile = path.join(path.dirname(file), "pid")
  let child = 0
  await withShell(file, Effect.gen(function*() {
    // setsid puts the job in a new session: no kill of the group reaches it.
    let pgid = 0
    yield* Shell.use((shell) =>
      shell.run("setsid sh -c 'echo $$ > pid; exec sleep 60' > /dev/null 2>&1 & while [ ! -s pid ]; do sleep 0.01; done", {
        started: (id) => Effect.sync(() => (pgid = id))
      })
    )
    child = Number(fs.readFileSync(pidFile, "utf8"))
    expect(alive(child)).toBe(true)
    // It is in a process group of its own, not in the command's.
    const group = Number(fs.readFileSync("/proc/" + child + "/stat", "utf8").split(") ")[1]!.split(" ")[2])
    expect(group).toBe(child)
    expect(group).not.toBe(pgid)
  }))
  expect(await eventually(() => !alive(child))).toBe(true)
})

test("a launch kills what a crashed launch left behind, and nothing else", async () => {
  const file = newFile()
  const [crashed, other] = ["crashed-" + crypto.randomUUID(), "other-" + crypto.randomUUID()]
  // A database with one launch that ended, as a crash leaves it.
  await withShell(file, Effect.void, { runTag: "first" })
  write(file, "update everchat_launch set run_tag = ?", [crashed])
  const spawn = (tag: string) => Bun.spawn(["sleep", "60"], { env: { ...process.env, [TAG]: tag }, stdout: "ignore", stderr: "ignore" })
  const [left, bystander] = [spawn(crashed), spawn(other)]
  try {
    await withShell(file, Effect.void)
    await left.exited
    expect(left.signalCode).toBe("SIGKILL")
    expect(bystander.exitCode).toBe(null)
    expect(bystander.signalCode).toBe(null)
    // With no tag, nothing is killed.
    expect(await Effect.runPromise(sweep(new Set()))).toBe(0)
  } finally {
    bystander.kill("SIGKILL")
    left.kill("SIGKILL")
  }
})

// A sweep that lists more than once
// ---------------------------------

// The processes that the cases below start: each is killed in a `finally`.
const started: Array<Bun.Subprocess> = []
const stopAll = () => {
  for (const proc of started.splice(0)) proc.kill("SIGKILL")
}

// Starts `sleep 60` with the tag, and waits (busily, at most 2 s) until its
// environment shows the tag: a spawn may return before the program runs.
// It gives the pid.
const born = (tag: string): number => {
  const proc = Bun.spawn(["sleep", "60"], { env: { ...process.env, [TAG]: tag }, stdout: "ignore", stderr: "ignore" })
  started.push(proc)
  for (const end = Date.now() + 2_000; Date.now() < end;) {
    try {
      if (fs.readFileSync("/proc/" + proc.pid + "/environ", "utf8").includes(TAG + "=" + tag)) break
    } catch {
      // Not there yet.
    }
  }
  return proc.pid
}

test("a process born after the first list: the sweep finds it in the next list, kills it too, and counts both", async () => {
  const tag = "born-" + crypto.randomUUID()
  try {
    const first = born(tag)
    let scans = 0
    let second = 0
    // The real list, then a new process with the tag, then the old list.
    const scan = (tags: ReadonlySet<string>) => {
      scans += 1
      const list = tagged(tags)
      if (scans === 1) second = born(tag)
      return list
    }
    expect(await Effect.runPromise(sweep(new Set([tag]), scan))).toBe(2)
    expect(await eventually(() => !alive(first) && !alive(second))).toBe(true)
  } finally {
    stopAll()
  }
})

test("a chain: each list's step starts one more process, three times; all are killed, and the sweep stops at the first list with none new", async () => {
  const tag = "chain-" + crypto.randomUUID()
  try {
    // Each list holds every process started so far: one that the sweep has
    // killed may still be listed until it has ended.
    const pids = [born(tag)]
    let scans = 0
    const scan = () => {
      scans += 1
      const list = [...pids]
      if (scans <= 3) pids.push(born(tag))
      return list
    }
    expect(await Effect.runPromise(sweep(new Set([tag]), scan))).toBe(4)
    expect(scans).toBe(5)
    expect(await eventually(() => pids.every((pid) => !alive(pid)))).toBe(true)
  } finally {
    stopAll()
  }
})

test("the bound: a list that always gives one new live process ends the sweep after SCANS (8) lists", async () => {
  const tag = "bound-" + crypto.randomUUID()
  try {
    let scans = 0
    // Past 32 lists the test's list is empty, so that a sweep with no bound
    // still ends (and fails the case) without starting processes for ever.
    const scan = () => {
      scans += 1
      return scans > 32 ? [] : [born(tag)]
    }
    expect(SCANS).toBe(8)
    expect(await Effect.runPromise(sweep(new Set([tag]), scan))).toBe(8)
    expect(scans).toBe(8)
  } finally {
    stopAll()
  }
})

test("nothing with the tag: one list, and 0; no tag: no list, and 0", async () => {
  let scans = 0
  const scan = (tags: ReadonlySet<string>) => {
    scans += 1
    return tagged(tags)
  }
  expect(await Effect.runPromise(sweep(new Set(["none-" + crypto.randomUUID()]), scan))).toBe(0)
  expect(scans).toBe(1)
  expect(await Effect.runPromise(sweep(new Set(), scan))).toBe(0)
  expect(scans).toBe(1)
})
