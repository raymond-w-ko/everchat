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
//              `<name>.<function>`. An identifier, and no name that a
//              built-in function or the sandbox has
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
// as long as the provider's definitions stay the same.
//
// What is left out, each with one line on the standard error:
//
// - what the client refuses (its AGENTS.md, "The load"), or the whole
//   provider when it did not answer or its list failed: the chat then loads
//   with the built-in functions alone;
// - a function that needs an approval (the mark `io.everchat/approval` of its
//   definition): no route of the host can answer one, so its call would wait
//   for ever;
// - a name of the config that the provider does not have.
//
// A line comes once, and again only after a load in which its cause was
// gone: chats load all the time, and each load would say the same.
//
// Each name of the config that a chat did not get is one of its `absent`
// functions: a program that calls it all the same (its turn began in another
// process, whose head had it) gets an error that says so.
//
// The connection of a load lives in the chat's scope, and ends at its unload.

import { Effect, Logger, Redacted, Schema, type Scope } from "effect"
import * as net from "node:net"
import { toCodemodeIdentifier } from "@everchat/core/declarations"
import { FUNCTION_NAME_MAX, HOSTED, refusals } from "@everchat/core/functions"
import type { Server } from "@everchat/mcp"
import type { ChatName, Provided } from "@everchat/stack"

// The most functions that the config may name: as many as the client takes.
export const FUNCTIONS_MAX = 100

export interface Provider {
  readonly name: string
  readonly url: string
  readonly functions: ReadonlyArray<string>
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/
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
      !IDENTIFIER.test(name) || name.length >= FUNCTION_NAME_MAX - 1
        ? `Expected a name that is an identifier (letters, digits, _ and $, not first a digit), of at most ${FUNCTION_NAME_MAX - 2} characters`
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

// The load of the provider's functions for a chat, as `hostedStack` takes it.
// The client, and the SDK of MCP with it, is loaded only here: a host with no
// provider pays for no module of it.
export const providerFunctions = (provider: Provider, key: Redacted.Redacted<string>): Effect.Effect<(chat: ChatName) => Effect.Effect<Provided, never, Scope.Scope>> =>
  Effect.gen(function*() {
    const [{ CHAT, HOSTED_LIMITS, load, TENANT, withMeta }, { HOSTED_ANSWERS, httpTransport }] = yield* Effect.promise(() =>
      Promise.all([import("@everchat/mcp"), import("@everchat/mcp/http")])
    )
    const server: Server = {
      name: provider.name,
      transport: () => httpTransport(provider.url, { authorization: "Bearer " + Redacted.value(key) }, HOSTED_ANSWERS),
      approval: "deny",
      tools: Object.fromEntries(provider.functions.map((tool) => [tool, "auto" as const])),
      marked: true
    }
    // The lines of the last load.
    let told: ReadonlySet<string> = new Set()
    const tell = (lines: ReadonlySet<string>) =>
      Effect.suspend(() => {
        const fresh = [...lines].filter((line) => !told.has(line))
        told = lines
        return diagnostic(Effect.forEach(fresh, (line) => Effect.logWarning(line), { discard: true }))
      })
    return (chat) =>
      Effect.gen(function*() {
        // With no bound of the server's count of tools: one that the config
        // names may come after any number of others, which cost nothing here.
        // The client's own lines are dropped: `tell` says what it refused.
        const got = yield* load([server], { ...HOSTED_LIMITS, beside: HOSTED, tools: Number.POSITIVE_INFINITY }).pipe(
          Effect.provideService(Logger.CurrentLoggers, new Set())
        )
        const entries = withMeta(got.entries.filter((one) => one.approval !== true), { [TENANT]: chat.tenant, [CHAT]: chat.chat })
        const has = new Set(got.entries.map((one) => one.tool))
        const refused = new Map(got.refused.map((one) => [one.tool, one.reason]))
        // Of the whole provider: none of its functions is there.
        const none = refused.get(undefined)
        const lines = none !== undefined
          ? [`the provider "${provider.name}" gave no function: ${none}`]
          : [
            ...got.entries.filter((one) => one.approval === true).map((one) => [one.tool, "It needs an approval, which nobody can give in a hosted chat."]),
            ...provider.functions.filter((tool) => !has.has(tool)).map((tool) => [tool, refused.get(tool) ?? "The provider does not have it."])
          ].map(([tool, why]) => `the function "${tool}" of the provider "${provider.name}" is left out: ${why}`)
        yield* tell(new Set(lines))
        const there = new Set(entries.map((one) => one.tool))
        return { entries, absent: provider.functions.filter((tool) => !there.has(tool)).map((tool) => functionOf(provider.name, tool)) }
      })
  })
