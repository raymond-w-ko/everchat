// A fake provider for the tests: a server of MCP over HTTP on 127.0.0.1, made
// with the SDK's own handler of the protocol's version. `calls` holds the
// params of each call of a tool, `keys` each `authorization` that came.

import { createMcpHandler, Server as Low } from "@modelcontextprotocol/server"

export type Definition = Record<string, unknown>
export const tool = (name: string, extra: Definition = {}): Definition => ({ name, description: "Does " + name + ".", inputSchema: { type: "object" }, ...extra })

export interface Call {
  readonly name: string
  readonly arguments?: Record<string, unknown>
  readonly _meta: Record<string, unknown>
}

export const provide = (given: {
  // Read at each request for the list, so a case may change it.
  readonly tools: ReadonlyArray<Definition>
  // The result of a call; "done" with none.
  readonly call?: (call: Call) => Record<string, unknown>
  // An answer in the handler's place.
  readonly front?: (request: Request) => Response | undefined
}) => {
  const calls: Array<Call> = []
  const keys = new Set<string | null>()
  const handler = createMcpHandler(() => {
    const low = new Low({ name: "test", version: "1.0.0" }, { capabilities: { tools: {} } })
    low.setRequestHandler("tools/list", async () => ({ tools: given.tools }) as never)
    low.setRequestHandler("tools/call", async (request) => (given.call?.(request.params as unknown as Call) ?? { content: [{ type: "text", text: "done" }] }) as never)
    return low as never
  }, { legacy: "reject" })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: async (request) => {
      keys.add(request.headers.get("authorization"))
      const front = given.front?.(request)
      if (front !== undefined) return front
      const message = (await request.clone().json()) as { method: string; params: Call }
      if (message.method === "tools/call") calls.push(message.params)
      return handler.fetch(request)
    }
  })
  return { url: `http://127.0.0.1:${server.port}/mcp`, calls, keys, stop: () => Promise.all([handler.close(), server.stop(true)]) }
}
