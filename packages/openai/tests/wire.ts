// A fake OpenAI wire for the tests of any package (`@everchat/openai/testing`):
// `fakeWire`, whose answers a test gives; `reply`, a reply of it; and
// `wireError`, an error of it. No request leaves the process.

import { Layer, Stream } from "effect"
import { type Event, type Reply, type Request, type Wire, WireError } from "@everchat/core/request"
import { OpenAI } from "../src/openai.ts"

// A reply of a fake wire.
export const reply = (asked: Request, over: Partial<Reply> = {}): Reply => ({
  output: [],
  text: "a line",
  calls: [],
  stop: "done",
  usage: { input: 100, cacheRead: 0, cacheWrite: 0, output: 5, searches: 0 },
  diagnosis: null,
  pick: asked.pick,
  id: "resp_1",
  request: "req_1",
  ...over
})

// A fake OpenAI wire: `answer` gives the reply to the n-th send (1, 2, ...),
// or the error it fails with. `sent` holds the requests.
export const fakeWire = (answer: (asked: Request, n: number) => Reply | WireError) => {
  const sent: Array<Request> = []
  const wire: Wire = {
    send: (asked) =>
      Stream.suspend(() => {
        sent.push(asked)
        const got = answer(asked, sent.length)
        return got instanceof WireError ? Stream.fail(got) : Stream.make<Array<Event>>({ type: "text", delta: got.text }, { type: "end", reply: got })
      })
  }
  return { sent, wire, layer: Layer.succeed(OpenAI, OpenAI.of(wire)) }
}

// An error of a fake wire, of `kind`.
export const wireError = (kind: WireError["kind"], over: Partial<WireError> = {}) =>
  new WireError({ kind, message: "it failed", retry: kind === "busy" || kind === "cut", began: false, after: null, status: null, code: null, request: null, ...over })
