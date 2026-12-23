// R12: the token use of a chat for a backend, `GET /v1/chats/{chat}/usage`
// (docs/host.md, section 3, "R12: the token use of a chat"). It runs behind
// the gate's `backend` (http.ts): the place, the method, no `Origin`, the
// backend's token. Then, in this order:
//
// 1. the chat: `Chats.reads` finds it for the token's tenant, else `404
//    no_chat`, the one answer for another tenant's chat, a UUID that no chat
//    has and a text that is no UUID;
// 2. the query: `after`, 0 when it is not given, and `limit`, from 1 to
//    1,000, 100 when it is not given, each a whole number in decimal digits
//    (http.ts, `wholeNumber`); else `400 bad_request`;
// 3. the read of the store and its cut, with a place of `reads` (reads.ts),
//    as R3's: it loads no chat and needs no channel.
//
// `200` is `{"usage": [...]}`: the entries after the number `after`, in the
// order of their numbers, at most `limit`, and at most `pageBytes` bytes but
// for the first entry, which is always given. An entry is one reply of a
// model (a row of `everchat_usage`): a step of a turn, or a compaction. A
// chat's numbers run from 1 with no gap, in the order of the commits, and a
// row never changes: so a backend that asks again after its last number
// until the list is empty has each entry one time.

import { Effect } from "effect"
import type { Chats, UsageRecord } from "@everchat/core/store"
import { answer, cutList, placed, queryOf } from "./history.ts"
import { type Backed, type Gate, Refused, wholeNumber } from "./http.ts"
import type { Limits } from "./limits.ts"
import type { ReadPlaces } from "./reads.ts"

// R12's `limit` when it is not given, and its largest: the store's own bound
// of one read (`Reading.usageAfter`).
export const USAGE = 100
export const USAGE_MAX = 1_000

// An entry's JSON. `expected`, `node` and `micros` of the row stay in the
// database: they judge the cache and the tree, and no wire gives a price.
export const usageJson = (row: UsageRecord) => ({
  n: row.id,
  served: row.served,
  turn: row.turn,
  pick: row.pick,
  request: row.request,
  input: row.input,
  cacheRead: row.cacheRead,
  cacheWrite: row.cacheWrite,
  output: row.output,
  searches: row.searches,
  created: row.created
})

const refuse = (code: Refused["code"]) => Effect.fail(new Refused({ code }))

// R12 behind the gate, as a function of the path's chat.
export const usageRoute = (gate: Gate, chats: typeof Chats.Service, places: ReadPlaces, limits: Pick<Limits, "pageBytes">) => (chat: string) =>
  gate.backend("R12", ({ request, tenant }: Backed) =>
    Effect.gen(function*() {
      const reads = yield* chats.reads(tenant, chat).pipe(Effect.catchTag("NoChat", () => refuse("no_chat")))
      const query = queryOf(request.url)
      const after = query.has("after") ? wholeNumber(query.get("after")) : 0
      const limit = query.has("limit") ? wholeNumber(query.get("limit")) : USAGE
      if (after === undefined || limit === undefined || limit < 1 || limit > USAGE_MAX) return yield* refuse("bad_request")
      return answer(yield* placed(
        places,
        Effect.map(reads.usageAfter(after, limit), (rows) => cutList("usage", rows.map(usageJson), limits.pageBytes))
      ))
    }))
