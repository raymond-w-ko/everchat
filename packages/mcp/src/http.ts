// The connection to an MCP server over HTTP
// =========================================
// The transport that the client (client.ts) gets for a server with an
// address: the one that the local connectors use, and that a hosted
// deployment uses for its provider. It is the SDK's transport, with fixed
// headers and no sign-in flow, behind a transport of EverChat's own that
// holds three rules. The headers may hold the key of the server, and what a
// server answers is input from outside.
//
// - The bytes of an answer are bounded while they are read (`Answers`).
//   The SDK reads a whole answer into memory before any check of the client
//   can act, so the bound is here, in the `fetch` that the SDK gets: past
//   it, nothing more is read, the server's stream is closed, and the
//   request fails. What counts is the body after its decompression: the
//   whole message, not only the result's text. `call` bounds each answer
//   to a call of a tool; `list` bounds all other answers of the connection
//   together (the version's discovery and every page of the list of tools:
//   what a load reads).
// - No text of an HTTP error leaves this file. An answer with a status that
//   is no success loses its body and its headers before the SDK sees it, and
//   each error of a request is an `HttpError`, whose sentence is one of this
//   file's, with the status at most: never the SDK's text, which holds the
//   body of the answer, a part of a text that is no JSON, or a header. This
//   holds for an error of the protocol that comes with such a status too. The
//   SDK's reports to `onerror` are dropped for the same reason.
// - A text that repeats a header's value has it taken out (`TAKEN`), in
//   each message of the server before the client sees it: a result, an error
//   of the protocol, a definition, at any depth, a key of an object too. What
//   is looked for: each header's value of at least `SECRET` characters (a
//   shorter one is no key, and its text may be anywhere, as "1"), and the
//   part after its scheme (`Bearer <key>`). The headers of `PLAIN` are left
//   out: they hold no key, and their values are words of the protocol, as
//   its version. Limits: a value is found as it
//   was sent, so not in another encoding (base64, percent escapes), nor cut
//   in two; a value that is no key is taken out too; and a key in the
//   address is not looked for: a key belongs in a header.
//
// A request ends with its answer. The SDK leaves a request open whose stream
// ended with no answer, up to the client's time limit: here it fails at
// once. Nothing asks for a stream again: in the protocol's version that the
// client pins, one request is one POST. A request that the client gives up
// (its time limit, an interruption) closes its POST, which is how that
// version tells the server that it is cancelled.

import { StreamableHTTPClientTransport, type Transport } from "@modelcontextprotocol/client"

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

// The fewest characters of a header's value that is taken out of a text,
// and what stands in its place.
export const SECRET = 8
export const TAKEN = "[a header's value, taken out]"

// The headers whose values stay, by their names in small letters.
const PLAIN: ReadonlySet<string> = new Set([
  "accept", "accept-encoding", "accept-language", "cache-control", "content-type", "mcp-protocol-version", "origin", "user-agent"
])

// Why a request failed, as a sentence's end in EverChat's own words. With
// `status` when the server answered with one that is no success.
export class HttpError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

// The header that names a request to the `fetch` below: the SDK gives that
// function no other sign of the message that it sends. It is never sent.
const REQUEST = "x-everchat-request"

// A request whose answer has not come: `call`, whether it is a call of a
// tool; `end`, which settles it once (with an error, or answered); then what
// the `fetch` saw of its answer: the status, and whether it is a stream of
// events, which comes after the SDK's `send` has returned.
interface Open {
  readonly call: boolean
  readonly end: (error?: HttpError) => void
  status?: number
  stream?: boolean
}

// The texts to take out: the longest first, so that a value goes whole
// before its part does.
const secretsOf = (headers: Readonly<Record<string, string>>): ReadonlyArray<string> => {
  const found = new Set<string>()
  for (const [name, header] of Object.entries(headers)) {
    if (PLAIN.has(name.toLowerCase())) continue
    // The value as it is sent, and the part after its scheme.
    const value = header.trim()
    for (const one of [value, value.replace(/^\S+\s+/, "")]) if (one.length >= SECRET) found.add(one)
  }
  return [...found].sort((a, b) => b.length - a.length)
}

// Takes `secrets` out of every text and key of a message, in its place. No
// recursion: a message may be nested as deep as its bytes let it.
const clean = (message: object, secrets: ReadonlyArray<string>): void => {
  if (secrets.length === 0) return
  const taken = (text: string) => secrets.reduce((left, one) => left.includes(one) ? left.split(one).join(TAKEN) : left, text)
  const left: Array<Record<string, unknown>> = [message as Record<string, unknown>]
  for (let one = left.pop(); one !== undefined; one = left.pop()) {
    for (const key of Object.keys(one)) {
      const value = one[key]
      const put = typeof value === "string" ? taken(value) : value
      // An array's keys are its places: only an object's are texts.
      const name = Array.isArray(one) ? key : taken(key)
      if (put !== value || name !== key) {
        if (name !== key) delete one[key]
        // Never an assignment: a key may be `__proto__`.
        Object.defineProperty(one, name, { value: put, writable: true, enumerable: true, configurable: true })
      }
      if (typeof put === "object" && put !== null) left.push(put as Record<string, unknown>)
    }
  }
}

// The transport to the server at `url`, with `headers` on each request.
export const httpTransport = (url: string, headers: Readonly<Record<string, string>>, answers: Answers): Transport => {
  const secrets = secretsOf(headers)
  const open = new Map<string, Open>()
  // The bytes read of all the answers but those to calls.
  let listed = 0

  // The body of an answer, read under its bound.
  const bounded = (body: ReadableStream<Uint8Array>, request: Open): ReadableStream<Uint8Array> => {
    const reader = body.getReader()
    let read = 0
    const past = (count: number) => request.call ? (read += count) > answers.call : (listed += count) > answers.list
    return new ReadableStream({
      pull: async (controller) => {
        try {
          const got = await reader.read()
          if (got.done) return controller.close()
          if (!past(got.value.byteLength)) return controller.enqueue(got.value)
          request.end(new HttpError(request.call ? `its answer is more than ${answers.call} bytes` : `the answers of its load are more than ${answers.list} bytes`))
          await reader.cancel()
        } catch {
          request.end(new HttpError("its answer was cut"))
        }
        controller.error(new HttpError("its answer was cut"))
      },
      cancel: () => reader.cancel()
    })
  }

  // What the SDK gets of an answer: the status, the body of a success under
  // its bound, and the two headers that it needs (the type of the body, and
  // where a redirect goes: the SDK follows one within the server's origin
  // only).
  const send = async (to: string | URL, init?: RequestInit): Promise<Response> => {
    const sent = new Headers(init?.headers)
    const request = open.get(sent.get(REQUEST) ?? "")
    sent.delete(REQUEST)
    const response = await fetch(to, { ...init, headers: sent })
    const type = response.headers.get("content-type")
    const location = response.headers.get("location")
    const kept = { ...(type === null ? {} : { "content-type": type }), ...(location === null ? {} : { location }) }
    if (request !== undefined) {
      request.status = response.status
      request.stream = type !== null && /^\s*text\/event-stream\s*(;|$)/i.test(type)
      if (response.ok && response.body !== null) return new Response(bounded(response.body, request), { status: response.status, headers: kept })
    }
    // The body is not read. Its close may fail: the connection is over then.
    void response.body?.cancel().catch(() => {})
    return new Response(null, { status: response.status, headers: kept })
  }

  const inner = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { ...headers } },
    fetch: send,
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 }
  })

  // Why the SDK's send of a request failed, by what its `fetch` saw.
  const why = (request: Open): HttpError =>
    request.status === undefined
      ? new HttpError("the request got no answer")
      : request.status >= 300
      ? new HttpError(`the server answered with the HTTP status ${request.status}`, request.status)
      : new HttpError("its answer does not fit the protocol")

  const outer: Transport = {
    // The SDK then cancels a request by its signal, which closes its POST.
    hasPerRequestStream: true,
    start: () => inner.start(),
    close: () => inner.close(),
    setProtocolVersion: (version) => inner.setProtocolVersion(version),
    send: (message, options) => {
      if (!("method" in message && "id" in message)) {
        return inner.send(message).catch(() => {
          throw new HttpError("a message could not be sent")
        })
      }
      const key = String(message.id)
      return new Promise((resolve, reject) => {
        const request: Open = {
          call: message.method === "tools/call",
          end: (error) => {
            open.delete(key)
            if (error === undefined) resolve()
            else reject(error)
          }
        }
        open.set(key, request)
        const none = () => request.end(new HttpError("its answer ended with no result"))
        inner.send(message, {
          ...(options?.requestSignal === undefined ? {} : { requestSignal: options.requestSignal }),
          headers: { ...options?.headers, [REQUEST]: key },
          onRequestStreamEnd: none
        }).then(
          // An answer that is no stream has come whole by now.
          () => request.stream === true ? undefined : none(),
          () => request.end(why(request))
        )
      })
    }
  }
  inner.onclose = () => outer.onclose?.()
  inner.onmessage = (message) => {
    clean(message, secrets)
    outer.onmessage?.(message)
    if (!("method" in message)) open.get(String(message.id))?.end()
  }
  return outer
}
