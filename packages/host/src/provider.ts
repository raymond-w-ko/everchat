// The provider
// ============
// The functions of a deployment's own, for its hosted chats: a provider, a
// service that speaks MCP over HTTP, which the config of the hosted entry
// names (main.ts, `provider`). This file has the form of that part of the
// config, and the load of the functions for a chat, which `hostedStack`
// (`@everchat/stack`) runs at each load of a chat. The client is
// `@everchat/mcp`: it checks the definitions, the arguments and the results,
// and bounds each answer.
//
// The config (`ProviderSchema`), a field more refused, as in all of it:
//
//   name       the namespace of its functions: a program calls
//              `<name>.<function>`. Letters, digits and `_`, no digit
//              first, and no name that a built-in function or the sandbox has
//   url        its address: `https:`, or `http:` for this machine only
//              (`localhost`, 127.0.0.0/8, `::1`). No user, password or
//              fragment: the key goes in a header
//   functions  the tools that a chat may use, by the names that the provider
//              gives them, 1 to 100. Every other tool is refused: the model
//              does not see it, and no program can call it. So a tool that
//              the provider adds does nothing until the config names it
//
// The key is no part of the config: it comes from the environment
// (`EVERCHAT_PROVIDER_KEY`, main.ts) and goes as the bearer token of each
// request.
//
// Who calls. Each call carries the UUIDs of the chat's tenant and of the
// chat in its `_meta` (`TENANT` and `CHAT` of `@everchat/mcp`). They say
// which chat asks, and they are no proof of a person: whoever holds the key
// can call for any chat, and EverChat knows no persons. So this is enough
// only for functions whose answers are the same for everyone. A function
// that reads or changes a person's own things waits for a proof of the
// person, which does not exist yet.
//
// One list for all chats. The load asks for the list with no name of a chat,
// so every chat of a deployment has the same functions, and the same head,
// as long as the provider's definitions stay the same, in whatever order it
// sends them.
//
// The kept list. The process keeps the last list that worked, with its
// connection, and each chat's load takes it:
//
// - A list younger than `FRESH` is taken as it is. An older one is asked for
//   again, and the chat waits for the answer. One load runs at a time, for
//   all chats: it belongs to the process, so a chat that stops waiting (its
//   load's deadline) does not end it for the others.
// - A load ends within 5 s (`HOSTED_LIMITS.load`), whatever the provider
//   does, and a chat waits for one load at most. When it failed, none begins
//   for `RETRY`: meanwhile no chat waits.
// - After a load that failed, the chats get the kept list, however old it is:
//   a call says what is wrong until the provider is back. With no kept list
//   (a new process), a chat loads with the built-in functions alone, and gets
//   the provider's at a later load of it.
// - A loaded chat keeps the list of its load. So a list that changed changes
//   a chat's head only at its next load. A list's connection closes once a
//   newer list is there and the last chat of it is unloaded. No chat waits
//   for that close.
//
// It is in memory only: it is a copy of what the provider says, which each
// process asks for again, and an old list in the database would give a new
// process functions that nobody has checked since.
//
// The calls at one time (`CALLS`). A call takes a place of its chat, then one
// of its tenant, then one of the process, each in the order of the calls that
// wait. Past a cap it waits, and the wait counts in the 30 s of the call
// (`HOSTED_LIMITS.call`): one that gets no turn in that time was never sent,
// and its error says so.
//
// No fault of a provider leaves this file but as an error in the program's
// result: the load gives no error, so a chat's load never fails for it.
//
// What is left out, each with one line on the standard error:
//
// - what the client refuses (its AGENTS.md, "The load");
// - a function that needs an approval (the mark `io.everchat/approval` of its
//   definition): no route of the host can answer one, so its call would wait
//   for ever;
// - a name of the config that the provider does not have.
//
// A line comes once, and again only after a list in which its cause was
// gone. A load that failed has one line, and again only for another reason or
// after a load that worked. A list that differs from the kept one has one
// line, which names what is new, changed and gone.
//
// Each name of the config that a chat did not get is one of its `absent`
// functions: a program that calls it all the same (its turn began in another
// process, whose head had it) gets an error that says so.

import { Clock, Deferred, Effect, Exit, Logger, Redacted, Schema, Scope, Semaphore } from "effect"
import * as net from "node:net"
import { renderDeclarations, toCodemodeIdentifier } from "@everchat/core/declarations"
import { type Declaration, type Entry, FUNCTION_NAME_MAX, FunctionError, HOSTED, refusals } from "@everchat/core/functions"
import { globalOf } from "@everchat/core/head"
import type { Outside, Server } from "@everchat/mcp"
import type { ChatName, Provided } from "@everchat/stack"

// The most functions that the config may name: as many as the client takes.
export const FUNCTIONS_MAX = 100

// How long a list is taken as it is, and how long after a load that failed
// the next one may begin, in ms (docs/host.md, section 8, "The provider's
// numbers", says why these).
export const FRESH = 60_000
export const RETRY = 30_000

// The most calls of the provider at one time: of a chat, of a tenant's chats
// together, and of the process.
export const CALLS = { chat: 4, tenant: 16, process: 64 } as const

export interface Provider {
  readonly name: string
  readonly url: string
  readonly functions: ReadonlyArray<string>
}

// The provider's name. No `$`, though an identifier may have it: a person
// writes the name into a statement or a command (docs/deploy.md).
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
// A tool's name, as the protocol advises it.
const TOOL = /^[A-Za-z0-9_.-]{1,128}$/

// The name of a tool's function, as the client makes it.
const functionOf = (name: string, tool: string): string => name + "." + toCodemodeIdentifier(tool)

// Whether `host`, of a parsed address, is this machine.
const isLoopback = (host: string): boolean => host === "localhost" || host === "[::1]" || (net.isIPv4(host) && host.startsWith("127."))

export const isProviderUrl = (text: string): boolean => {
  if (!URL.canParse(text)) return false
  const url = new URL(text)
  return url.username === "" && url.password === "" && url.hash === "" && (url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname)))
}

// What the core's check of a list (`refusals`) says of functions of these
// names beside the built-in ones.
const wrongOf = (names: ReadonlyArray<string>) => refusals([...HOSTED, ...names.map((name) => ({ name, description: "", signature: "()" }))])

export const ProviderSchema = Schema.Struct({
  name: Schema.String.check(
    Schema.makeFilter((name) =>
      !NAME.test(name) || name.length >= FUNCTION_NAME_MAX - 1
        ? `Expected a name of letters, digits and _, not first a digit, of at most ${FUNCTION_NAME_MAX - 2} characters`
        : wrongOf([name + ".x"])[0]?.reason
    )
  ),
  url: Schema.String.check(
    Schema.makeFilter((url) => (isProviderUrl(url) ? undefined : "Expected an https: address (http: only for localhost, 127.0.0.1 or ::1), with no user, password or fragment"))
  ),
  functions: Schema.Array(Schema.String.check(Schema.makeFilter((tool) => (TOOL.test(tool) ? undefined : "Expected a tool's name: 1 to 128 letters, digits, _, . and -"))))
    .check(Schema.makeFilter((tools) => (tools.length >= 1 && tools.length <= FUNCTIONS_MAX ? undefined : `Expected 1 to ${FUNCTIONS_MAX} names`)))
}).check(Schema.makeFilter(({ functions, name }) => {
  const names = functions.map((tool) => functionOf(name, tool))
  const wrong = wrongOf(names).map((one) => ({ path: ["functions", names.lastIndexOf(one.name)], issue: one.reason }))
  names.forEach((one, i) => {
    if (one.length > FUNCTION_NAME_MAX) wrong.push({ path: ["functions", i], issue: `Its function's name has ${one.length} characters, more than ${FUNCTION_NAME_MAX}` })
  })
  return wrong.length === 0 ? undefined : wrong
}))

const diagnostic = Effect.annotateLogs("source", "provider")

// A list that worked: its functions, the names of the config that it does not
// have, each function as the model reads it (by its tool), the scope of its
// connection, and how many loaded chats use it.
interface List {
  readonly entries: ReadonlyArray<Outside>
  readonly absent: ReadonlyArray<string>
  readonly shown: ReadonlyMap<string, string>
  readonly scope: Scope.Closeable
  chats: number
}

// A declaration as the head has it. Two lists are the same when these texts
// are: the order of a schema's keys, for one, is not in them.
const shownOf = (declaration: Declaration): string => renderDeclarations({ globals: [{ ...globalOf(declaration), execute: () => undefined }] })

// The functions of the provider for each chat, as `hostedStack` takes them.
// The scope is the process's: it holds the list, its connection and the load
// under way. Nothing is asked before the first chat loads, so the host starts
// with the provider down. The client, and the SDK of MCP with it, is loaded
// only here: a host with no provider pays for no module of it.
export const providerFunctions = (provider: Provider, key: Redacted.Redacted<string>): Effect.Effect<(chat: ChatName) => Effect.Effect<Provided, never, Scope.Scope>, never, Scope.Scope> =>
  Effect.gen(function*() {
    const [{ CHAT, HOSTED_LIMITS, load, TENANT, withMeta }, { HOSTED_ANSWERS, httpTransport }] = yield* Effect.promise(() =>
      Promise.all([import("@everchat/mcp"), import("@everchat/mcp/http")])
    )
    const own = yield* Effect.scope
    const server: Server = {
      name: provider.name,
      transport: () => httpTransport(provider.url, { authorization: "Bearer " + Redacted.value(key) }, HOSTED_ANSWERS),
      approval: "deny",
      tools: Object.fromEntries(provider.functions.map((tool) => [tool, "auto" as const])),
      marked: true,
      secrets: [Redacted.value(key)]
    }
    const warn = (line: string) => diagnostic(Effect.logWarning(line))
    // The time that passed, in ms: no change of the machine's clock moves it.
    const passed = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n))

    // The kept list, the load under way, and the time before which no other
    // begins. Then what was said: why each function is left out, by its tool,
    // and why the last load failed.
    let kept: List | undefined
    let loading: Deferred.Deferred<void> | undefined
    let next = Number.NEGATIVE_INFINITY
    let told: ReadonlyMap<string, string> = new Map()
    let down: string | undefined

    // Ends a list's connection, in a fiber of the process: nobody waits.
    const close = (scope: Scope.Closeable) => Effect.asVoid(Effect.forkIn(Scope.close(scope, Exit.void), own))

    const refresh = Effect.gen(function*() {
      const scope = yield* Scope.fork(own)
      // With no bound of the server's count of tools: one that the config
      // names may come after any number of others, which cost nothing here.
      // The client's own lines are dropped: this file says what it refused.
      const got = yield* load([server], { ...HOSTED_LIMITS, beside: HOSTED, tools: Number.POSITIVE_INFINITY }).pipe(
        Scope.provide(scope),
        Effect.provideService(Logger.CurrentLoggers, new Set())
      )
      const now = yield* passed
      const refused = new Map(got.refused.map((one) => [one.tool, one.reason]))
      // Of the whole provider: there is no list.
      const none = refused.get(undefined)
      if (none !== undefined) {
        next = now + RETRY
        yield* close(scope)
        const line = kept === undefined
          ? `the provider "${provider.name}" gave no function: ${none}`
          : `the provider "${provider.name}" gave no list, and the chats keep the last one that worked: ${none}`
        if (line !== down) yield* warn(line)
        down = line
        return
      }
      const entries = got.entries.filter((one) => one.approval !== true)
      const shown = new Map(entries.map((one) => [one.tool, shownOf(one.declaration)]))
      const gated = new Set(got.entries.filter((one) => one.approval === true).map((one) => one.tool))
      const out = new Map(provider.functions.filter((tool) => !shown.has(tool)).map((tool) => [
        tool,
        gated.has(tool) ? "It needs an approval, which nobody can give in a hosted chat." : refused.get(tool) ?? "The provider does not have it."
      ]))
      const before = kept
      next = now + FRESH
      kept = { entries, absent: [...out.keys()].map((tool) => functionOf(provider.name, tool)), shown, scope, chats: 0 }
      down = undefined
      if (before !== undefined && before.chats === 0) yield* close(before.scope)
      // What the list has not any more is said in the line of its change.
      const gone = new Set(before === undefined ? [] : [...before.shown.keys()].filter((tool) => !shown.has(tool)))
      const fresh = [...out].filter(([tool, why]) => told.get(tool) !== why && !gone.has(tool))
      told = out
      if (before !== undefined) {
        const parts = [
          ["new", [...shown.keys()].filter((tool) => !before.shown.has(tool)).map((tool) => `"${tool}"`)],
          ["changed", [...shown].filter(([tool, text]) => before.shown.has(tool) && before.shown.get(tool) !== text).map(([tool]) => `"${tool}"`)],
          ["gone", [...gone].map((tool) => `"${tool}" (${out.get(tool)})`)]
        ] as const
        const said = parts.filter(([, tools]) => tools.length > 0).map(([what, tools]) => `${what}: ${tools.join(", ")}`)
        if (said.length > 0) yield* warn(`the list of the provider "${provider.name}" changed, and each chat has it from its next load: ${said.join("; ")}`)
      }
      for (const [tool, why] of fresh) yield* warn(`the function "${tool}" of the provider "${provider.name}" is left out: ${why}`)
    })

    // Until the kept list is as good as it gets now: with a load when one may
    // begin, and with a wait for the one under way. The load is the process's
    // fiber, and only the wait ends with the caller.
    const current = Effect.uninterruptibleMask((restore) =>
      Effect.gen(function*() {
        if ((yield* passed) < next) return
        let one = loading
        if (one === undefined) {
          const mine = one = loading = Deferred.makeUnsafe<void>()
          const end = Effect.sync(() => {
            loading = undefined
            Deferred.doneUnsafe(mine, Exit.void)
          })
          yield* Effect.forkIn(Effect.ensuring(refresh, end), own)
        }
        yield* restore(Deferred.await(one))
      })
    )

    // The places of the calls at one time (the head comment): the process's,
    // and each tenant's while a chat of it is loaded.
    const all = yield* Semaphore.make(CALLS.process)
    const tenants = new Map<string, { readonly places: Semaphore.Semaphore; chats: number }>()
    const placesOf = (tenant: string) =>
      Effect.map(
        Effect.acquireRelease(
          Effect.sync(() => {
            const one = tenants.get(tenant) ?? { places: Semaphore.makeUnsafe(CALLS.tenant), chats: 0 }
            tenants.set(tenant, one)
            one.chats += 1
            return one
          }),
          (one) =>
            Effect.sync(() => {
              one.chats -= 1
              if (one.chats === 0) tenants.delete(tenant)
            })
        ),
        (one) => one.places
      )

    // The work of `entry` in its turn, the wait and the call under one limit.
    const inTurn = (entry: Outside, places: ReadonlyArray<Semaphore.Semaphore>): Entry["run"] => (args, caller) =>
      Effect.flatMap(passed, (began) => {
        const { name } = entry.declaration
        let sent = false
        // A turn that comes as the time ends (the calls before it timed out)
        // sends nothing: the limit below ends it.
        const work = Effect.flatMap(passed, (now) => {
          if (now - began >= HOSTED_LIMITS.call) return Effect.never
          sent = true
          return entry.run(args, caller)
        })
        return places.reduceRight((inner, place) => Semaphore.withPermit(place, inner), work).pipe(
          Effect.timeoutOrElse({
            duration: HOSTED_LIMITS.call,
            orElse: () =>
              Effect.fail(
                new FunctionError({
                  message: sent
                    ? `${name}: no answer in ${HOSTED_LIMITS.call} ms, with the wait for its turn.`
                    : `${name}: it got no turn in ${HOSTED_LIMITS.call} ms, since too many calls run at one time: it was not sent.`
                })
              )
          })
        )
      })

    return (chat) =>
      Effect.gen(function*() {
        yield* current
        const list = yield* Effect.acquireRelease(
          Effect.sync(() => {
            if (kept !== undefined) kept.chats += 1
            return kept
          }),
          (list) => {
            if (list === undefined) return Effect.void
            list.chats -= 1
            return list.chats === 0 && list !== kept ? close(list.scope) : Effect.void
          }
        )
        if (list === undefined) return { entries: [], absent: provider.functions.map((tool) => functionOf(provider.name, tool)) }
        const places = [yield* Semaphore.make(CALLS.chat), yield* placesOf(chat.tenant), all]
        return {
          entries: withMeta(list.entries, { [TENANT]: chat.tenant, [CHAT]: chat.chat }).map((one) => ({ ...one, run: inTurn(one, places) })),
          absent: list.absent
        }
      })
  })
