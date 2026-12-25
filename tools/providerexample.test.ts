// Tests of the example provider (tools/providerexample.ts), as a process of its
// own, with EverChat's client on the limits of a hosted chat: its two functions
// and their answers, the key, the line of each call, and both versions of the
// protocol. A chat that uses it: packages/host/tests/hosted.test.ts.

import { afterAll, expect, test } from "bun:test"
import { Effect, Exit, Scope } from "effect"
import path from "node:path"
import { CHAT, HOSTED_LIMITS, load, TENANT, withMeta } from "@everchat/mcp"
import { HOSTED_ANSWERS, httpTransport } from "@everchat/mcp/http"

const EXAMPLE = path.join(import.meta.dir, "providerexample.ts")
const KEY = "a-key-of-the-tests-9b3e6f1d7c40a285"
const CALLER = { turn: 1, program: 1, call: 2 }

const start = (key: string | undefined, args: ReadonlyArray<string>) =>
  Bun.spawn([process.execPath, EXAMPLE, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", ...(key === undefined ? {} : { EVERCHAT_PROVIDER_KEY: key }) }
  })

const open: Array<ReturnType<typeof start>> = []
afterAll(async () => {
  for (const one of open) {
    one.kill("SIGKILL")
    await one.exited
  }
})

// The example once it serves: its address, and all that it writes, after its end.
const serving = async () => {
  const proc = start(KEY, ["--port", "0"])
  open.push(proc)
  const address = Promise.withResolvers<string>()
  const all = (async () => {
    const decoder = new TextDecoder()
    let said = ""
    for await (const chunk of proc.stdout) {
      said += decoder.decode(chunk, { stream: true })
      if (said.includes("\n")) address.resolve(said.split("\n")[0]!)
    }
    address.reject(new Error("the example ended with no address"))
    return said
  })()
  const end = async () => {
    proc.kill("SIGTERM")
    return { code: await proc.exited, out: await all }
  }
  return { url: await address.promise, end }
}

test("the example provider: a search, a read, a refusal with its reason; one line for each call, with the tenant and the chat and nothing of what was asked", async () => {
  const { end, url } = await serving()
  const [tenant, chat] = [crypto.randomUUID(), crypto.randomUUID()]
  const scope = await Effect.runPromise(Scope.make())
  const got = await Effect.runPromise(
    load([{ name: "guide", transport: () => httpTransport(url, { authorization: "Bearer " + KEY }, HOSTED_ANSWERS), approval: "auto", tools: {}, marked: true }], { ...HOSTED_LIMITS, beside: [] }).pipe(Scope.provide(scope))
  )
  expect(got.refused).toEqual([])
  expect(got.declarations.map((one) => one.name)).toEqual(["guide.read", "guide.search"])
  const call = (entries: typeof got.entries, name: string, args: Record<string, unknown>) =>
    Effect.runPromise(Effect.match(entries.find((one) => one.declaration.name === name)!.run([args], CALLER), { onSuccess: (value) => value, onFailure: (error) => error.message }))
  const mine = withMeta(got.entries, { [TENANT]: tenant, [CHAT]: chat })
  expect(await call(mine, "guide.search", { query: "Password" })).toEqual({ found: [{ id: "reset-password", title: "Reset your password" }] })
  expect(await call(mine, "guide.search", { query: "?" })).toEqual({ found: [] })
  expect(await call(mine, "guide.read", { id: "reset-password" })).toStartWith("Reset your password\n\nOpen Settings")
  expect(await call(mine, "guide.read", { id: "constructor" })).toBe("guide.read: the server gave an error: There is no help text with this id. Search first.")
  // A caller that says something else in the place of a UUID writes no line of its own.
  await call(withMeta(got.entries, { [TENANT]: "a\nb" }), "guide.read", { id: "invite-people" })
  await Effect.runPromise(Scope.close(scope, Exit.void))
  const line = (name: string) => `function=${name} tenant=${tenant} chat=${chat}\n`
  expect(await end()).toEqual({ code: 0, out: url + "\n" + line("search") + line("search") + line("read") + line("read") + "function=read tenant=none chat=none\n" })
})

test("the example provider: a request with no key or a wrong one gets 401; one of the older version of the protocol is served too, as the SDK's defaults have it", async () => {
  const { end, url } = await serving()
  const ask = (authorization?: string) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(authorization === undefined ? {} : { authorization }) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } })
    })
  for (const wrong of [undefined, KEY, "Bearer " + KEY + "x", "Bearer "]) expect((await ask(wrong)).status).toBe(401)
  const got = await ask("Bearer " + KEY)
  expect([got.status, await got.text()]).toEqual([200, expect.stringContaining(`"protocolVersion":"2025-06-18"`)])
  expect((await end()).code).toBe(0)
})

test("the example provider does not start with no key, a short one, or arguments that it does not know", async () => {
  for (const [key, args] of [[undefined, []], ["k".repeat(31), []], [KEY, ["--port"]], [KEY, ["--port", "65536"]], [KEY, ["4683"]]] as const) {
    const proc = start(key, args)
    expect([await proc.exited, await new Response(proc.stdout).text(), await new Response(proc.stderr).text()]).toEqual([2, "", expect.stringMatching(/^usage: [^\n]*\n$/)])
  }
})
