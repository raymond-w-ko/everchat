// The connection to an MCP server over HTTP
// =========================================
// The transport that the client (client.ts) gets for a server with an
// address: the one that the local connectors use, and that a hosted
// deployment uses for its provider. It is the SDK's transport, with fixed
// headers and no sign-in flow, behind a transport of EverChat's own that
// holds three rules. The headers may hold the key of the server, and what a
// server answers is input from outside. The key in a text that is no HTTP
// error is the client's to take out (secrets.ts).
//
// - One request, one answer, one connection. Each request has an SDK's
//   transport of its own, so a reply can only be that of the POST that it came
//   back on. Its id must be the request's: one with another id is a fault of
//   that request alone, and reaches no other; so is a second reply in an
//   answer of JSON. A stream of events ends at its first reply, and nothing
//   after it is read. Once the reply is there, or the request ends in any other way (a
//   fault, a time limit, an interruption, the connection's close), its POST is
//   closed, also when the server would hold its stream open. So nothing that
//   has ended holds one of the requests that Bun sends at one time (256 for a
//   process). A message of the server that is no reply is dropped: the client
//   offers nothing that a server could ask for or report to.
// - The bytes of an answer are bounded while they are read (`Answers`).
//   The SDK reads a whole answer into memory before any check of the client
//   can act, so the bound is here, in the `fetch` that the SDK gets: past
//   it, nothing more is read, and the request fails. What counts is the body
//   after its decompression: the whole message, not only the result's text.
//   `call` bounds each answer to a call of a tool; `list` bounds all other
//   answers of the connection together (the version's discovery and every page
//   of the list of tools: what a load reads).
// - No text of an HTTP error leaves this file. An answer with a status that
//   is no success loses its body and its headers before the SDK sees it, and
//   each error of a request is an `HttpError`, whose sentence is one of this
//   file's, with the status at most: never the SDK's text, which holds the
//   body of the answer, a part of a text that is no JSON, or a header. This
//   holds for an error of the protocol that comes with such a status too. The
//   SDK's reports to `onerror` are dropped for the same reason. A request
//   that got no answer says why where a person can mend it (`FAULTS`): the
//   host's name that is not found, and the server's certificate.
//
// An answer that ends with no reply fails its request at once: the SDK would
// leave it open up to the client's time limit. Nothing asks for a stream
// again: in the protocol's version that the client pins, one request is one
// POST. The close of a POST with no reply is also how that version tells the
// server that the request is cancelled.

import { type JSONRPCMessage, StreamableHTTPClientTransport, type Transport } from "@modelcontextprotocol/client"

// The bounds of the answers' bytes: `list`, of all the answers of a load
// together; `call`, of each answer to a call.
export interface Answers {
  readonly list: number
  readonly call: number
}

// The local program's: two times the most bytes of a call's result (`HARD`
// of the core's limit.ts), so that a result is refused by its size there,
// with its count, and this bound only holds the process's memory.
export const LOCAL_ANSWERS: Answers = { list: 134_217_728, call: 134_217_728 }

// A hosted chat's, which shares its process with others: 4 MiB and 1 MiB.
export const HOSTED_ANSWERS: Answers = { list: 4_194_304, call: 1_048_576 }

// Why a request failed, as a sentence's end in EverChat's own words. With
// `status` when the server answered with one that is no success.
export class HttpError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

// Why a request got no answer, by the code of Bun's error: the faults that are
// of the address or of the certificate, and not of a server that is away.
const UNTRUSTED = "the server's certificate is of no authority that this process trusts"
const NO_NAME = "the name of the server's host cannot be found"
const FAULTS: ReadonlyMap<unknown, string> = new Map([
  ["ENOTFOUND", NO_NAME],
  ["EAI_AGAIN", NO_NAME],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", UNTRUSTED],
  ["UNABLE_TO_GET_ISSUER_CERT", UNTRUSTED],
  ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", UNTRUSTED],
  ["SELF_SIGNED_CERT_IN_CHAIN", UNTRUSTED],
  ["DEPTH_ZERO_SELF_SIGNED_CERT", UNTRUSTED],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "the server's certificate names another host"],
  ["CERT_HAS_EXPIRED", "the server's certificate has expired"],
  ["CERT_NOT_YET_VALID", "the server's certificate is not valid yet"]
])

// The transport to the server at `url`, with `headers` on each request.
export const httpTransport = (url: string, headers: Readonly<Record<string, string>>, answers: Answers): Transport => {
  const address = new URL(url)
  // The end of each request under way.
  const open = new Set<(error: HttpError) => void>()
  let closed = false
  // The bytes read of all the answers but those to calls.
  let listed = 0

  const outer: Transport = {
    // The SDK then cancels a request by its signal alone.
    hasPerRequestStream: true,
    start: async () => {},
    close: async () => {
      if (closed) return
      closed = true
      outer.onclose?.()
      for (const end of [...open]) end(new HttpError("the connection was closed"))
    },
    send: (message, options) =>
      new Promise((resolve, reject) => {
        // The client sends requests only: in this version a server hears of a
        // cancelled one by the close of its POST.
        if (closed || !("method" in message && "id" in message)) return reject(new HttpError("it cannot be sent"))
        if (options?.requestSignal?.aborted) return reject(new HttpError("it was given up"))
        const call = message.method === "tools/call"
        // What came of the answer: its status, or why there is none, whether
        // it is a stream of events, and its reply.
        let status: number | undefined
        let fault: string | undefined
        let stream = false
        let reply: JSONRPCMessage | undefined

        // The end of the request, once: with its reply, or with why not. The
        // close aborts its POST, whatever it does then.
        const end = (error?: HttpError) => {
          if (!open.delete(end)) return
          void inner.close()
          if (error !== undefined) return reject(error)
          outer.onmessage?.(reply!)
          resolve()
        }

        // The body of an answer, read under its bound.
        const bounded = (body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> => {
          const reader = body.getReader()
          let read = 0
          const past = (count: number) => call ? (read += count) > answers.call : (listed += count) > answers.list
          return new ReadableStream({
            pull: async (controller) => {
              try {
                const got = await reader.read()
                if (got.done) return controller.close()
                if (!past(got.value.byteLength)) return controller.enqueue(got.value)
                end(new HttpError(call ? `its answer is more than ${answers.call} bytes` : `the answers of its load are more than ${answers.list} bytes`))
              } catch {
                end(new HttpError("its answer was cut"))
              }
              controller.error(new HttpError("its answer was cut"))
            },
            cancel: () => reader.cancel()
          })
        }

        // What the SDK gets of an answer: the status, the body of a success
        // under its bound, and the two headers that it needs (the type of the
        // body, and where a redirect goes: the SDK follows one within the
        // server's origin only). A success that can hold no reply, by its status
        // or its type, has no body: the SDK would read it to its end.
        const answered = async (to: string | URL, init?: RequestInit): Promise<Response> => {
          status = undefined
          const response = await fetch(to, init).catch((error: { readonly code?: unknown } | undefined) => {
            fault = FAULTS.get(error?.code)
            throw error
          })
          const type = response.headers.get("content-type")
          const location = response.headers.get("location")
          const kept = { ...(type === null ? {} : { "content-type": type }), ...(location === null ? {} : { location }) }
          status = response.status
          const kind = status === 202 ? undefined : type?.split(";", 1)[0]!.trim().toLowerCase()
          stream = kind === "text/event-stream"
          if (response.ok && response.body !== null && (stream || kind === "application/json")) return new Response(bounded(response.body), { status, headers: kept })
          // The body is not read. Its close may fail: the connection is over.
          void response.body?.cancel().catch(() => {})
          return new Response(null, { status, headers: kept })
        }

        const none = () => end(new HttpError("its answer ended with no result"))
        const inner = new StreamableHTTPClientTransport(address, {
          requestInit: { headers: { ...headers } },
          fetch: answered,
          reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 }
        })
        inner.onmessage = (one) => {
          if ("method" in one) return
          if (one.id !== message.id || reply !== undefined) return end(new HttpError("its answer is not of this request alone"))
          reply = one
          // A stream may go on for ever. An answer that is none comes whole,
          // and may hold a second reply: it ends below.
          if (stream) end()
        }
        open.add(end)
        options?.requestSignal?.addEventListener("abort", () => end(new HttpError("it was given up")), { once: true })
        inner.start().then(() => inner.send(message, { ...(options?.headers === undefined ? {} : { headers: options.headers }), onRequestStreamEnd: none })).then(
          () => stream ? undefined : reply === undefined ? none() : end(),
          // Why, by what the `fetch` saw: the SDK's error has the server's
          // text.
          () =>
            end(
              status === undefined
                ? new HttpError(fault ?? "the request got no answer")
                : status >= 300
                ? new HttpError(`the server answered with the HTTP status ${status}`, status)
                : new HttpError("its answer does not fit the protocol")
            )
        )
      })
  }
  return outer
}
