// Tests of the scratch of a test run (scratch.sh): where it is made and
// what it sets, on a directory in memory, on one mounted `noexec`, and with
// none; its lock, held
// by the run's shell and each process that it starts; its removal at the
// shell's end; and, at a run's start, the removal of the scratches whose
// lock can be taken, and no other. Each case sources the script in a child
// `sh`, with a new directory of the case in place of /dev/shm
// (`EVERCHAT_SCRATCH_SHM`): no case touches /dev/shm. A process of a run
// that outlives its shell waits on a FIFO of the case, so the case ends it
// with no wait on the clock.

import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { socketOf } from "@everchat/mariadb/testing"

const SCRIPT = path.join(import.meta.dir, "scratch.sh")
const SH = Bun.which("sh")!

// A new directory of the case.
const place = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), name + "-"))

// A child `sh` that sources the script, then runs `then`.
const shell = (then: string, env: Record<string, string>) =>
  Bun.spawn([SH, "-c", `. '${SCRIPT}'\n${then}`], {
    env: { ...process.env, ...env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe"
  })

// Its first `count` lines, as soon as it printed them.
const lines = async (child: { readonly stdout: ReadableStream<Uint8Array> }, count: number) => {
  const reader = child.stdout.getReader()
  let text = ""
  while (text.split("\n").length <= count) {
    const { value, done } = await reader.read()
    if (done) break
    text += new TextDecoder().decode(value)
  }
  reader.releaseLock()
  return text.split("\n").slice(0, count)
}

// Reads its output to the end.
const drain = async (child: { readonly stdout: ReadableStream<Uint8Array> }) => {
  const reader = child.stdout.getReader()
  while (!(await reader.read()).done);
  reader.releaseLock()
}

// Whether a process holds the lock of the file `lock`: `flock -n` cannot take it.
const held = (lock: string) => Bun.spawnSync(["flock", "-n", lock, "true"]).exitCode === 1

// The scratch's lines: its path, TMPDIR, the templates.
const SAY = 'printf "%s\\n" "$scratch" "$TMPDIR" "$EVERCHAT_MARIADB_TEMPLATES"'

test("on a writable directory in place of /dev/shm: the scratch is a new ecm-* there, it is TMPDIR, the templates are in it, its lock is held while the shell runs; the shell's exit removes it", async () => {
  const shm = place("shm")
  const child = shell(`${SAY}\nread -r line || :`, { EVERCHAT_SCRATCH_SHM: shm, TMPDIR: place("tmp") })
  const [scratch, tmpdir, templates] = await lines(child, 3)
  expect(path.dirname(scratch!)).toBe(shm)
  expect(path.basename(scratch!)).toMatch(/^ecm-[A-Za-z0-9]{6}$/)
  expect([tmpdir, templates]).toEqual([scratch, scratch + "/templates"])
  expect(fs.readdirSync(scratch!)).toEqual(["lock"])
  expect(held(path.join(scratch!, "lock"))).toBe(true)
  await child.stdin.end()
  expect(await child.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([])
})

// The case of no writable directory in place of /dev/shm, given as `shm`,
// with TMPDIR given as `tmp` (`real` is where it leads): the scratch is
// under TMPDIR in its given form and is TMPDIR, a socket's path under it is
// no longer than under TMPDIR before the scratch, and what a killed run
// wrote under it is removed by the next run.
const fallback = async (shm: string, tmp = place("tmp"), real = tmp) => {
  const killed = shell(`${SAY}\nmkdir -p "$TMPDIR/everchat-run-x/db-y/m-z/data" && : > "$TMPDIR/everchat-run-x/db-y/m-z/data/ibdata1"\nkill -s KILL $$`, {
    EVERCHAT_SCRATCH_SHM: shm,
    TMPDIR: tmp
  })
  const [scratch, tmpdir, templates] = await lines(killed, 3)
  expect(await killed.exited).not.toBe(0)
  expect([path.dirname(scratch!), tmpdir, templates]).toEqual([tmp, scratch, scratch + "/templates"])
  // The old layout: TMPDIR, then tools/tmproot.ts's root, a test's place,
  // and the server's directory and socket (`everchat-run-XXXXXX/db-XXXXXX/mariadb-XXXXXX/s.sock`).
  const before = Buffer.byteLength(tmp) + 52
  expect(Buffer.byteLength(socketOf(path.join(tmpdir!, "everchat-run-XXXXXX", "db-XXXXXX")))).toBeLessThanOrEqual(before)
  expect(fs.readdirSync(real)).toEqual([path.basename(scratch!)])
  const next = shell("", { EVERCHAT_SCRATCH_SHM: shm, TMPDIR: tmp })
  expect(await next.exited).toBe(0)
  expect(fs.readdirSync(real)).toEqual([])
}

test("with no directory in place of /dev/shm, or a file there: the scratch is under TMPDIR and is TMPDIR, a socket's path is no longer than before the scratch, and a killed run's data under it is removed by the next run", async () => {
  await fallback(path.join(place("shm"), "none"))
  const file = path.join(place("shm"), "file")
  fs.writeFileSync(file, "")
  await fallback(file)
})

test("a TMPDIR given through a link keeps its given form: the scratch's path is the link's, not the longer one that it leads to", async () => {
  // The link's target is longer than the link, as a short TMPDIR that leads to a long path.
  const real = path.join(place("tmp"), "a-longer-directory-that-the-link-leads-to")
  fs.mkdirSync(real)
  const link = path.join(place("l"), "t")
  fs.symlinkSync(real, link)
  await fallback(path.join(place("shm"), "none"), link, real)
})

// Root may write a directory of mode 0555, so the case would show nothing.
test.skipIf(process.getuid?.() === 0)("with a read-only directory in place of /dev/shm (skipped under root, which may write it): the scratch is under TMPDIR, as with none", async () => {
  const readOnly = place("shm")
  fs.chmodSync(readOnly, 0o555)
  try {
    await fallback(readOnly)
    expect(fs.readdirSync(readOnly)).toEqual([])
  } finally {
    fs.chmodSync(readOnly, 0o755)
  }
})

// A /dev/shm mounted `noexec` (ec-3.2): writable, but a program made there
// cannot run, and packages/sqlite/tests/crash.test.ts runs a compiled child
// from its temporary directory. The case mounts a file system in memory on
// a directory of its own, with the options given, in a namespace of its
// own (`unshare`, as root of that namespace only), and sources the script
// there; it gives the scratch's path and what the directory holds then.
const UNSHARE = (() => {
  try {
    return Bun.spawnSync(["unshare", "-rm", "true"]).exitCode === 0
  } catch {
    return false
  }
})()
const mounted = (options: string) => {
  const shm = place("shm")
  const tmp = place("tmp")
  const done = Bun.spawnSync(["unshare", "-rm", SH, "-c", `mount -t tmpfs -o ${options} none '${shm}' || exit 9\n. '${SCRIPT}'\nprintf '%s\\n' "$scratch"\nls -A '${shm}'`], {
    env: { ...process.env, EVERCHAT_SCRATCH_SHM: shm, TMPDIR: tmp },
    stdout: "pipe",
    stderr: "pipe"
  })
  const [scratch, ...held] = done.stdout.toString().trim().split("\n")
  return { code: done.exitCode, shm, tmp, scratch: scratch!, held, left: fs.readdirSync(tmp) }
}

test.skipIf(!UNSHARE)("a directory in place of /dev/shm mounted noexec (skipped with no unshare to a namespace of the user): the scratch is under TMPDIR, and the probe left nothing there; mounted with exec, the scratch is there", () => {
  const noexec = mounted("noexec")
  expect(noexec.code).toBe(0)
  expect(path.dirname(noexec.scratch)).toBe(noexec.tmp)
  expect(noexec.held).toEqual([])
  expect(noexec.left).toEqual([])
  const exec = mounted("exec")
  expect(exec.code).toBe(0)
  expect(path.dirname(exec.scratch)).toBe(exec.shm)
  expect(exec.held).toEqual([path.basename(exec.scratch)])
})

test("SIGTERM and SIGINT: the scratch is removed, and the shell ends with 143 and 130", async () => {
  const shm = place("shm")
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130]] as const) {
    const child = shell(`${SAY}\nread -r line || :`, { EVERCHAT_SCRATCH_SHM: shm })
    const [scratch] = await lines(child, 3)
    expect(fs.existsSync(scratch!)).toBe(true)
    child.kill(signal)
    expect([signal, await child.exited]).toEqual([signal, code])
    expect([signal, fs.readdirSync(shm)]).toEqual([signal, []])
  }
})

test("a scratch whose shell was killed with SIGKILL, with no process of its run left, is removed at the next run's start", async () => {
  const shm = place("shm")
  const killed = shell(`${SAY}\nkill -s KILL $$`, { EVERCHAT_SCRATCH_SHM: shm })
  const [left] = await lines(killed, 3)
  expect(await killed.exited).not.toBe(0)
  expect(fs.readdirSync(shm)).toEqual([path.basename(left!)])
  const next = shell(SAY, { EVERCHAT_SCRATCH_SHM: shm })
  const [own] = await lines(next, 3)
  expect(own).not.toBe(left)
  expect(await next.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([])
})

// A run whose shell alone was killed with SIGKILL while a process that it
// started still runs: `start` is the shell's line that starts it in the
// background, with `$fifo` in it, the process's wait. The process says
// `held` once it runs, and then the case kills the shell. Then: the next
// run keeps the scratch, whose lock the process holds; the process ends at
// a writer of its FIFO (the end of its output, which it alone still holds,
// shows it); and a run after that removes the scratch.
const keptWhileHeld = async (start: string) => {
  const shm = place("shm")
  const fifo = path.join(place("fifo"), "fifo")
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
  const killed = shell(`${SAY}\n${start.replaceAll("$fifo", `'${fifo}'`)}\nwait`, { EVERCHAT_SCRATCH_SHM: shm })
  let released = false
  try {
    const [scratch, , , said] = await lines(killed, 4)
    expect(said).toBe("held")
    killed.kill("SIGKILL")
    expect(await killed.exited).not.toBe(0)
    const next = shell("", { EVERCHAT_SCRATCH_SHM: shm })
    expect(await next.exited).toBe(0)
    expect(fs.readdirSync(shm)).toEqual([path.basename(scratch!)])
    expect(held(path.join(scratch!, "lock"))).toBe(true)
    fs.closeSync(fs.openSync(fifo, "w"))
    released = true
    await drain(killed)
  } finally {
    killed.kill("SIGKILL")
    // A process still blocked on the FIFO: a writer that does not wait.
    if (!released) {
      try {
        fs.closeSync(fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK))
      } catch {
        // No reader: none is left.
      }
    }
  }
  const after = shell("", { EVERCHAT_SCRATCH_SHM: shm })
  expect(await after.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([])
}

test("a scratch whose shell alone was killed with SIGKILL, while a program that it started runs, is kept at the next run's start, and removed by a run after that program ended", async () => {
  await keptWhileHeld(`sh -c 'echo held; read -r line < "$1" || :' sh $fifo &`)
})

test("the same with a child that the shell forked and that runs no program (a subshell, no exec): it holds the lock from its fork", async () => {
  await keptWhileHeld(`( echo held; read -r line < $fifo || : ) &`)
})

test("at a run's start: a scratch whose lock is free is removed; one whose lock a process holds, one with no lock yet (only its lock.new), one with no lock, and a directory of another name are kept", async () => {
  const shm = place("shm")
  const make = (name: string, file: string | null) => {
    fs.mkdirSync(path.join(shm, name))
    if (file !== null) fs.writeFileSync(path.join(shm, name, file), "")
  }
  make("ecm-free00", "lock")
  make("ecm-held00", "lock")
  make("ecm-making", "lock.new")
  make("ecm-nolock", null)
  make("other-free0", "lock")
  // A process that holds the lock of `ecm-held00`.
  const holder = Bun.spawn(["flock", "-n", path.join(shm, "ecm-held00", "lock"), SH, "-c", "echo held; read -r line || :"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore"
  })
  try {
    expect(await lines(holder, 1)).toEqual(["held"])
    const next = shell("", { EVERCHAT_SCRATCH_SHM: shm })
    expect(await next.exited).toBe(0)
    expect(fs.readdirSync(shm).sort()).toEqual(["ecm-held00", "ecm-making", "ecm-nolock", "other-free0"])
  } finally {
    await holder.stdin.end()
    await holder.exited
  }
})

test("with no flock on the PATH: the run takes no lock, and its sweep removes nothing, also a scratch whose lock is free", async () => {
  const shm = place("shm")
  fs.mkdirSync(path.join(shm, "ecm-free00"))
  fs.writeFileSync(path.join(shm, "ecm-free00", "lock"), "")
  // A PATH with the programs that the script runs, but flock.
  const bin = place("bin")
  for (const name of ["mktemp", "rm", "mv", "ls"]) fs.symlinkSync(Bun.which(name)!, path.join(bin, name))
  const run = shell('ls -A "$scratch"', { EVERCHAT_SCRATCH_SHM: shm, PATH: bin })
  const [own] = await lines(run, 1)
  expect(await run.exited).toBe(0)
  expect(own).toBe("")
  expect(fs.readdirSync(shm)).toEqual(["ecm-free00"])
})
