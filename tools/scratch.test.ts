// Tests of the scratch of a run on MariaDB (scratch.sh): where it is made
// and what it sets, on a directory in memory and with none; its removal at
// the shell's end; and, at a run's start, the removal of the scratches of
// runs that are gone (no shell, and no process with the run's mark), and
// no other. Each case sources the script in a child `sh`, with a new
// directory of the case in place of /dev/shm (`EVERCHAT_SCRATCH_SHM`): no
// case touches /dev/shm. A process that holds a run's mark is a child
// `sh` that waits for the end of a pipe that the case holds, so the case
// ends it with no wait on the clock.

import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { socketOf } from "@everchat/mariadb/testing"

const SCRIPT = path.join(import.meta.dir, "scratch.sh")

// A new directory of the case.
const place = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), name + "-"))

// The environment of the case's children: the test's, with no mark of a run.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "EVERCHAT_SCRATCH")) as Record<string, string>

// A child `sh` that sources the script, then runs `then`.
const shell = (then: string, env: Record<string, string>) =>
  Bun.spawn(["sh", "-c", `. '${SCRIPT}'\n${then}`], {
    env: { ...ENV, ...env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe"
  })

// Its first `count` lines, as soon as it printed them.
const lines = async (child: ReturnType<typeof shell>, count: number) => {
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
const drain = async (child: ReturnType<typeof shell>) => {
  const reader = child.stdout.getReader()
  while (!(await reader.read()).done);
  reader.releaseLock()
}

// The start time of the process `pid`: field 22 of its `stat`.
const startOf = (pid: number) => {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
  return stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19]!
}

// The scratch's lines: its path, TMPDIR, the mark, the templates, its owner, the shell's pid.
const SAY = 'printf "%s\\n" "$scratch" "$TMPDIR" "$EVERCHAT_SCRATCH" "$EVERCHAT_MARIADB_TEMPLATES" "$(cat "$scratch/owner")" "$$"'

test("on a writable directory in place of /dev/shm: the scratch is a new ecm-* there, it is TMPDIR and the run's mark, the templates are in it, its owner is the shell's pid and start time; the shell's exit removes it", async () => {
  const shm = place("shm")
  const child = shell(`${SAY}\nread -r line || :`, { EVERCHAT_SCRATCH_SHM: shm, TMPDIR: place("tmp") })
  const [scratch, tmpdir, mark, templates, owner, pid] = await lines(child, 6)
  expect(path.dirname(scratch!)).toBe(shm)
  expect(path.basename(scratch!)).toMatch(/^ecm-[A-Za-z0-9]{6}$/)
  expect([tmpdir, mark, templates]).toEqual([scratch, scratch, scratch + "/templates"])
  expect(pid).toBe(String(child.pid))
  expect(owner).toBe(`${child.pid} ${startOf(child.pid)}`)
  await child.stdin.end()
  expect(await child.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([])
})

// The case of no writable directory in place of /dev/shm, given as `shm`:
// the scratch is under TMPDIR and is TMPDIR, a socket's path under it is no
// longer than under TMPDIR before the scratch, and what a killed run wrote
// under its TMPDIR is removed by the next run.
const fallback = async (shm: string) => {
  const tmp = place("tmp")
  const killed = shell(`${SAY}\nmkdir -p "$TMPDIR/everchat-run-x/db-y/m-z/data" && : > "$TMPDIR/everchat-run-x/db-y/m-z/data/ibdata1"\nkill -s KILL $$`, {
    EVERCHAT_SCRATCH_SHM: shm,
    TMPDIR: tmp
  })
  const [scratch, tmpdir, mark, templates] = await lines(killed, 6)
  expect(await killed.exited).not.toBe(0)
  expect([path.dirname(scratch!), tmpdir, mark, templates]).toEqual([tmp, scratch, scratch, scratch + "/templates"])
  // The old layout: TMPDIR, then tools/tmproot.ts's root, a test's place,
  // and the server's directory and socket (`everchat-run-XXXXXX/db-XXXXXX/mariadb-XXXXXX/s.sock`).
  const before = Buffer.byteLength(tmp) + 52
  expect(Buffer.byteLength(socketOf(path.join(tmpdir!, "everchat-run-XXXXXX", "db-XXXXXX")))).toBeLessThanOrEqual(before)
  expect(fs.readdirSync(tmp)).toEqual([path.basename(scratch!)])
  const next = shell("", { EVERCHAT_SCRATCH_SHM: shm, TMPDIR: tmp })
  expect(await next.exited).toBe(0)
  expect(fs.readdirSync(tmp)).toEqual([])
}

test("with no directory in place of /dev/shm, or a file there: the scratch is under TMPDIR and is TMPDIR, a socket's path is no longer than before the scratch, and a killed run's data under it is removed by the next run", async () => {
  await fallback(path.join(place("shm"), "none"))
  const file = path.join(place("shm"), "file")
  fs.writeFileSync(file, "")
  await fallback(file)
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

test("SIGTERM and SIGINT: the scratch is removed, and the shell ends with 143 and 130", async () => {
  const shm = place("shm")
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130]] as const) {
    const child = shell(`${SAY}\nread -r line || :`, { EVERCHAT_SCRATCH_SHM: shm })
    const [scratch] = await lines(child, 6)
    expect(fs.existsSync(scratch!)).toBe(true)
    child.kill(signal)
    expect([signal, await child.exited]).toEqual([signal, code])
    expect([signal, fs.readdirSync(shm)]).toEqual([signal, []])
  }
})

test("a scratch whose shell was killed with SIGKILL, with no process of its run left, is removed at the next run's start", async () => {
  const shm = place("shm")
  const killed = shell(`${SAY}\nkill -s KILL $$`, { EVERCHAT_SCRATCH_SHM: shm })
  const [left] = await lines(killed, 6)
  expect(await killed.exited).not.toBe(0)
  expect(fs.readdirSync(shm)).toEqual([path.basename(left!)])
  const next = shell(SAY, { EVERCHAT_SCRATCH_SHM: shm })
  const [own] = await lines(next, 6)
  expect(own).not.toBe(left)
  expect(await next.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([])
})

test("a scratch whose shell alone was killed with SIGKILL, while a process that it started runs, is kept at the next run's start, and removed by a run after that process ended", async () => {
  const shm = place("shm")
  // The process: a child `sh` with the run's mark, which waits for a writer
  // of the case's FIFO (not the shell's input, which Bun closes at the
  // shell's end); it says `held` once it runs, and then the case kills the
  // shell.
  const fifo = path.join(place("fifo"), "fifo")
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
  const killed = shell(`${SAY}\nsh -c 'echo held; read -r line < "$1" || :' sh '${fifo}' &\nwait`, { EVERCHAT_SCRATCH_SHM: shm })
  let released = false
  try {
    const [scratch, , , , , , held] = await lines(killed, 7)
    expect(held).toBe("held")
    killed.kill("SIGKILL")
    expect(await killed.exited).not.toBe(0)
    const next = shell("", { EVERCHAT_SCRATCH_SHM: shm })
    expect(await next.exited).toBe(0)
    expect(fs.readdirSync(shm)).toEqual([path.basename(scratch!)])
    // A writer opens and closes the FIFO: the process reads its end, and
    // ends. The end of its output, which it alone still holds, shows it.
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
})

test("at a run's start: a scratch whose owner's pid no process has, or a process started at another time has, is removed when no live process has its mark; a scratch with a live mark, with no owner yet, with an owner that cannot be read, and a directory of another name are kept", async () => {
  const shm = place("shm")
  const ended = Bun.spawn(["true"])
  await ended.exited
  const dead = `${ended.pid} ${startOf(process.pid)}\n`
  const scratches: Record<string, string | null> = {
    "ecm-ended0": dead,
    "ecm-again0": `${process.pid} 1\n`,
    "ecm-marked": dead,
    "ecm-markedx": dead,
    "ecm-making": null,
    "ecm-garble": "a pid\n",
    "ecm-nopids": "\n",
    "ecm-livenw": `${process.pid} ${startOf(process.pid)}\n`,
    "other-ended0": dead
  }
  for (const [name, owner] of Object.entries(scratches)) {
    fs.mkdirSync(path.join(shm, name))
    if (owner !== null) fs.writeFileSync(path.join(shm, name, "owner"), owner)
  }
  // A live process with the mark of `ecm-marked`, and of no other.
  const holder = Bun.spawn(["sh", "-c", "read -r line || :"], {
    env: { ...ENV, EVERCHAT_SCRATCH: path.join(shm, "ecm-marked") },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "ignore"
  })
  try {
    const next = shell("", { EVERCHAT_SCRATCH_SHM: shm })
    expect(await next.exited).toBe(0)
    expect(fs.readdirSync(shm).sort()).toEqual(["ecm-garble", "ecm-livenw", "ecm-making", "ecm-marked", "ecm-nopids", "other-ended0"])
  } finally {
    await holder.stdin.end()
    await holder.exited
  }
})

test("when the marks cannot be read (a grep with no -z), no scratch is removed, also one whose owner is gone", async () => {
  const shm = place("shm")
  const ended = Bun.spawn(["true"])
  await ended.exited
  fs.mkdirSync(path.join(shm, "ecm-ended0"))
  fs.writeFileSync(path.join(shm, "ecm-ended0", "owner"), `${ended.pid} ${startOf(process.pid)}\n`)
  // A grep that refuses -z, first in PATH.
  const bin = place("bin")
  fs.writeFileSync(path.join(bin, "grep"), '#!/bin/sh\ncase " $* " in *" -z "*) echo "grep: no -z" >&2; exit 2 ;; esac\nexec /usr/bin/env -S PATH="$REAL_PATH" grep "$@"\n', { mode: 0o755 })
  const next = shell("", { EVERCHAT_SCRATCH_SHM: shm, PATH: `${bin}:${process.env.PATH}`, REAL_PATH: process.env.PATH ?? "" })
  expect(await next.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual(["ecm-ended0"])
})
