// Tests of the scratch of a run on MariaDB (scratch.sh): where it is made
// and what it sets, on a directory in memory and with none; its removal at
// the shell's end; and, at a run's start, the removal of the scratches of
// runs that are gone, and no other. Each case sources the script in a child
// `sh`, with a new directory of the case in place of /dev/shm
// (`EVERCHAT_SCRATCH_SHM`): no case touches /dev/shm.

import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const SCRIPT = path.join(import.meta.dir, "scratch.sh")

// A new directory of the case.
const place = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), name + "-"))

// A child `sh` that sources the script, then runs `then`.
const shell = (then: string, env: Record<string, string>) =>
  Bun.spawn(["sh", "-c", `. '${SCRIPT}'\n${then}`], {
    env: { ...process.env, ...env },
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

// The start time of the process `pid`: field 22 of its `stat`.
const startOf = (pid: number) => {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
  return stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19]!
}

// The scratch's lines: its path, TMPDIR, the templates, its owner, the shell's pid.
const SAY = 'printf "%s\\n" "$scratch" "$TMPDIR" "$EVERCHAT_MARIADB_TEMPLATES" "$(cat "$scratch/owner")" "$$"'

test("on a writable directory in place of /dev/shm: the scratch is a new everchat-mariadb-* there, TMPDIR is the scratch, the templates are in it, its owner is the shell's pid and start time; the shell's exit removes it", async () => {
  const shm = place("shm")
  const child = shell(`${SAY}\nread -r line || :`, { EVERCHAT_SCRATCH_SHM: shm, TMPDIR: place("tmp") })
  const [scratch, tmpdir, templates, owner, pid] = await lines(child, 5)
  expect(path.dirname(scratch!)).toBe(shm)
  expect(path.basename(scratch!)).toMatch(/^everchat-mariadb-[A-Za-z0-9]{6}$/)
  expect(tmpdir).toBe(scratch)
  expect(templates).toBe(scratch + "/templates")
  expect(pid).toBe(String(child.pid))
  expect(owner).toBe(`${child.pid} ${startOf(child.pid)}`)
  await child.stdin.end()
  expect(await child.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([])
})

test("with no writable directory in place of /dev/shm (none there, or read-only): the scratch is under TMPDIR, and TMPDIR stays as given, so a socket's path is no longer than with no scratch", async () => {
  const readOnly = place("shm")
  fs.chmodSync(readOnly, 0o555)
  try {
    for (const shm of [path.join(place("shm"), "none"), readOnly]) {
      const tmp = place("tmp")
      const child = shell(SAY, { EVERCHAT_SCRATCH_SHM: shm, TMPDIR: tmp })
      const [scratch, tmpdir, templates] = await lines(child, 3)
      expect(await child.exited).toBe(0)
      expect([shm, path.dirname(scratch!), tmpdir, templates]).toEqual([shm, tmp, tmp, scratch + "/templates"])
      expect([shm, fs.readdirSync(tmp)]).toEqual([shm, []])
    }
    expect(fs.readdirSync(readOnly)).toEqual([])
  } finally {
    fs.chmodSync(readOnly, 0o755)
  }
})

test("SIGTERM and SIGINT: the scratch is removed, and the shell ends with 143 and 130", async () => {
  const shm = place("shm")
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130]] as const) {
    const child = shell(`${SAY}\nread -r line || :`, { EVERCHAT_SCRATCH_SHM: shm })
    const [scratch] = await lines(child, 5)
    expect(fs.existsSync(scratch!)).toBe(true)
    child.kill(signal)
    expect([signal, await child.exited]).toEqual([signal, code])
    expect([signal, fs.readdirSync(shm)]).toEqual([signal, []])
  }
})

test("a scratch whose shell was killed with SIGKILL is removed at the next run's start", async () => {
  const shm = place("shm")
  const killed = shell(`${SAY}\nkill -s KILL $$`, { EVERCHAT_SCRATCH_SHM: shm })
  const [left] = await lines(killed, 5)
  expect(await killed.exited).not.toBe(0)
  expect(fs.readdirSync(shm)).toEqual([path.basename(left!)])
  const next = shell(SAY, { EVERCHAT_SCRATCH_SHM: shm })
  const [own] = await lines(next, 5)
  expect(own).not.toBe(left)
  expect(await next.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([])
})

test("a scratch whose shell runs is kept at another run's start, and removed at its own end", async () => {
  const shm = place("shm")
  const running = shell(`${SAY}\nread -r line || :`, { EVERCHAT_SCRATCH_SHM: shm })
  const [kept] = await lines(running, 5)
  const next = shell(SAY, { EVERCHAT_SCRATCH_SHM: shm })
  expect(await next.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([path.basename(kept!)])
  await running.stdin.end()
  expect(await running.exited).toBe(0)
  expect(fs.readdirSync(shm)).toEqual([])
})

test("at a run's start: an owner's pid that no process has, or that a process started at another time has, is gone; a scratch with no owner yet, with an owner that cannot be read, and a directory of another name are kept", async () => {
  const shm = place("shm")
  const ended = Bun.spawn(["true"])
  await ended.exited
  const scratches: Record<string, string | null> = {
    "everchat-mariadb-ended0": `${ended.pid} ${startOf(process.pid)}\n`,
    "everchat-mariadb-again0": `${process.pid} 1\n`,
    "everchat-mariadb-making": null,
    "everchat-mariadb-garble": "a pid\n",
    "everchat-mariadb-nopids": "\n",
    "everchat-mariadb-livenw": `${process.pid} ${startOf(process.pid)}\n`,
    "other-run-ended0": `${ended.pid} ${startOf(process.pid)}\n`
  }
  for (const [name, owner] of Object.entries(scratches)) {
    fs.mkdirSync(path.join(shm, name))
    if (owner !== null) fs.writeFileSync(path.join(shm, name, "owner"), owner)
  }
  const next = shell("", { EVERCHAT_SCRATCH_SHM: shm })
  expect(await next.exited).toBe(0)
  expect(fs.readdirSync(shm).sort()).toEqual([
    "everchat-mariadb-garble",
    "everchat-mariadb-livenw",
    "everchat-mariadb-making",
    "everchat-mariadb-nopids",
    "other-run-ended0"
  ])
})
