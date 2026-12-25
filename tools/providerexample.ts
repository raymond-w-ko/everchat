#!/usr/bin/env bun
// An example provider
// ===================
// A small provider: an MCP server over HTTP that gives the chats of a hosted
// deployment two functions of its own, so that you can see one work, and copy
// this file for your own code. docs/deploy.md, "Functions of your own", is the
// guide. It is no part of EverChat, and not in the container image. The tests
// of the hosted entry start it (packages/host/tests/hosted.test.ts).
//
// Its tools, over a few made-up help texts. Both only read, and their answers
// are the same for everyone:
//
//   search  { query: string }: gives { found: [{ id, title }] }, the texts that
//           hold every word of the query.
//   read    { id: string }: gives one text whole. For an id that is not there,
//           a refusal with its reason, which the model's program gets.
//
// How to run it
//
//   EVERCHAT_PROVIDER_KEY=<a key> just provider-example [--port <n>]
//
// The key has 32 characters or more: `openssl rand -hex 32` makes one.
//
// It listens on 127.0.0.1 only, on port 4683 with no `--port` (0: any free
// port), and serves until a SIGTERM or a SIGINT (Ctrl+C). Its first line on the
// standard output is its address. Then it writes one line for each call: the
// function, and the tenant and the chat that asked. It does not write what was
// asked: those may be a person's words.
//
// How a host uses it: in the host's config (packages/host/src/main.ts), with the
// same key in the host's own EVERCHAT_PROVIDER_KEY:
//
//   "provider": { "name": "guide", "url": "http://127.0.0.1:4683/mcp", "functions": ["search", "read"] }
//
// A program of each chat then has `guide.search` and `guide.read`.

import { createMcpHandler, fromJsonSchema, McpServer, type ServerContext } from "@modelcontextprotocol/server"
import { createHash, timingSafeEqual } from "node:crypto"

const KEY = "EVERCHAT_PROVIDER_KEY"
const USAGE = `usage: ${KEY}=<32 characters or more> bun tools/providerexample.ts [--port <n>]  (0: any free port)`
const HOST = "127.0.0.1"
const PORT = 4683

const TEXTS = [
  { id: "reset-password", title: "Reset your password", text: "Open Settings, then Security, and choose Reset password. You get a mail with a link that works for one hour." },
  { id: "invite-people", title: "Invite people to a team", text: "Open the team's page and choose Invite. Only an owner of the team can invite people." },
  { id: "export-data", title: "Export a report", text: "Open the report and choose Export. The file is a table that a spreadsheet can open." }
]

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

// Who asks: EverChat puts the UUIDs of the tenant and of the chat into each
// call's `_meta`. They prove no person, and whoever has the key can send any:
// enough for texts that everyone may read, and for nothing else.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const callerOf = (context: ServerContext, key: string): string => {
  const value = context.mcpReq._meta?.[key]
  return typeof value === "string" && UUID.test(value) ? value : "none"
}
const log = (name: string, context: ServerContext) =>
  console.log(`function=${name} tenant=${callerOf(context, "io.everchat/tenant")} chat=${callerOf(context, "io.everchat/chat")}`)

// One server for each request, with its two tools. The names and the
// descriptions are in the first part of every request to the model: they hold
// nothing secret, and nothing that changes by itself, such as a date or a count.
const make = () => {
  const server = new McpServer({ name: "everchat-example-provider", version: "1.0.0" }, { capabilities: { tools: {} } })
  server.registerTool(
    "search",
    {
      description: "Searches the help texts. Gives the id and the title of each text that holds every word of the query.",
      inputSchema: fromJsonSchema<{ query: string }>({
        type: "object",
        properties: { query: { type: "string", description: "One word or a few", minLength: 1, maxLength: 200 } },
        required: ["query"],
        additionalProperties: false
      }),
      outputSchema: fromJsonSchema<{ found: Array<{ id: string; title: string }> }>({
        type: "object",
        properties: {
          found: {
            type: "array",
            items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"], additionalProperties: false }
          }
        },
        required: ["found"],
        additionalProperties: false
      }),
      annotations: { readOnlyHint: true }
    },
    async ({ query }, context) => {
      log("search", context)
      const asked = wordsOf(query)
      const found = TEXTS.filter((one) => {
        const words = new Set(wordsOf(one.title + " " + one.text))
        return asked.length > 0 && asked.every((word) => words.has(word))
      }).map(({ id, title }) => ({ id, title }))
      return { content: [{ type: "text", text: JSON.stringify({ found }) }], structuredContent: { found } }
    }
  )
  server.registerTool(
    "read",
    {
      description: "Reads one help text whole.",
      inputSchema: fromJsonSchema<{ id: string }>({
        type: "object",
        properties: { id: { type: "string", description: "An id that the search gave" } },
        required: ["id"],
        additionalProperties: false
      }),
      annotations: { readOnlyHint: true }
    },
    async ({ id }, context) => {
      log("read", context)
      const one = TEXTS.find((text) => text.id === id)
      return one === undefined
        ? { isError: true, content: [{ type: "text", text: "There is no help text with this id. Search first." }] }
        : { content: [{ type: "text", text: `${one.title}\n\n${one.text}` }] }
    }
  )
  return server
}

const hashOf = (text: string) => createHash("sha256").update(text).digest()

const serve = (key: string, port: number) => {
  // With its defaults the handler speaks the version 2026-07-28, which EverChat
  // needs, and the older ones too, for other clients.
  const handler = createMcpHandler(make)
  const wanted = hashOf("Bearer " + key)
  const server = Bun.serve({
    hostname: HOST,
    port,
    fetch: (request) => {
      if (new URL(request.url).pathname !== "/mcp") return new Response("Not found", { status: 404 })
      // The key first: with no right one, nothing of the request is read. The
      // hashes have one length, so the time of the comparison says nothing.
      if (!timingSafeEqual(hashOf(request.headers.get("authorization") ?? ""), wanted)) return new Response("Unauthorized", { status: 401 })
      return handler.fetch(request)
    }
  })
  console.log(`http://${HOST}:${server.port}/mcp`)
  const stop = () => void Promise.allSettled([handler.close(), server.stop(true)]).then(() => process.exit(0))
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
}

const main = (args: ReadonlyArray<string>) => {
  const key = process.env[KEY] ?? ""
  const given = args.length === 0 ? String(PORT) : args.length === 2 && args[0] === "--port" ? args[1]! : ""
  if (key.length < 32 || !/^\d{1,5}$/.test(given) || Number(given) > 65_535) {
    console.error(USAGE)
    process.exit(2)
  }
  serve(key, Number(given))
}

if (import.meta.main) {
  main(process.argv.slice(2))
}
