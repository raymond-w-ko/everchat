// R11: a new chat for a backend, `POST /v1/chats` (docs/host.md, section 3,
// "R11: a new chat"). It runs behind the gate's `backend` (http.ts): the
// place, the method, no `Origin`, the backend's token. Then, in this order:
//
// 1. the count of the rate: at most `tenantChats` in a window of
//    `tenantChatsWindow`, for the token's tenant (rate.ts); each request
//    that passed the gate counts, a repeat too, and one that then fails;
//    past it, `429 too_many` with `retry-after`;
// 2. `Content-Type`, as R1's, else `415 unsupported_type`;
// 3. the body: at most 16,384 bytes (`413`), read in at most `bodyRead`
//    (`408`);
// 4. its form: UTF-8 JSON, `{"chat": <UUID>, "pick": {"vendor", "model",
//    "effort", "speed"}}` with these fields and no other: a UUID in lower
//    case, as in a token, and four texts of the pick, each from 1 character
//    to its column's length (`everchat_pick` of the tables' description);
//    anything else, a `tenant` too, is `400 bad_request`;
// 5. `Chats.make` of the token's tenant with that UUID and that pick: one
//    transaction, whose first statement on MariaDB is the lease's fence.
//
// `200` is `{"chat": "<UUID>"}`: the same answer when the chat was there
// already, of this tenant and with this pick, so a backend that lost an
// answer asks again. `ChatTaken` is `409 chat_taken`: another chat has the
// UUID, another tenant's or this one's with another pick, and the answer
// does not say which. A fault of the store is `503 busy` when it was not
// reached, else `500 internal` (the gate's).
//
// The host does not ask whether the vendor has the pick's model: a chat with
// a wrong one is made, and its first turn fails.

import { Effect } from "effect"
import type { Chats, Pick } from "@everchat/core/store"
import { table } from "@everchat/core/tables"
import { bodyFields, fieldsOf, isJson } from "./body.ts"
import { type Backed, type Gate, jsonAnswer, Refused } from "./http.ts"
import type { Limits } from "./limits.ts"
import { makeRate } from "./rate.ts"
import { UUID } from "./token.ts"

// The bound of the body, in bytes: more than the largest pick at its worst
// escape.
export const NEW_CHAT_BODY = 16_384

const PICK_FIELDS = ["vendor", "model", "effort", "speed"] as const

// The most characters of each field of a pick: its column's length.
const MOST = Object.fromEntries(table("everchat_pick").columns.flatMap((column) =>
  column.type.type === "varchar" ? [[column.name, column.type.length]] : []
)) as Readonly<Record<typeof PICK_FIELDS[number], number>>

// The characters are Unicode's, as MariaDB counts them.
const isName = (value: unknown, most: number): value is string =>
  typeof value === "string" && value !== "" && value.isWellFormed() && [...value].length <= most

const pickOf = (value: unknown): Pick | undefined => {
  const fields = fieldsOf(value, PICK_FIELDS)
  if (fields === undefined) return undefined
  const { effort, model, speed, vendor } = fields
  return isName(vendor, MOST.vendor) && isName(model, MOST.model) && isName(effort, MOST.effort) && isName(speed, MOST.speed)
    ? { vendor, model, effort, speed }
    : undefined
}

const refuse = (code: Refused["code"]) => Effect.fail(new Refused({ code }))

// R11 behind the gate.
export const newChatRoute = (gate: Gate, chats: typeof Chats.Service, limits: Limits) => {
  const count = makeRate(limits.tenantChats, limits.tenantChatsWindow)
  return gate.backend("R11", ({ body, request, tenant }: Backed) =>
    Effect.gen(function*() {
      yield* count(tenant).pipe(
        Effect.catchTag("TooMany", (error) => Effect.fail(new Refused({ code: "too_many", retryAfter: error.seconds })))
      )
      if (!isJson(request)) return yield* refuse("unsupported_type")
      const fields = bodyFields(yield* body(NEW_CHAT_BODY), ["chat", "pick"])
      const pick = pickOf(fields?.pick)
      if (typeof fields?.chat !== "string" || !UUID.test(fields.chat) || pick === undefined) return yield* refuse("bad_request")
      const chat = yield* chats.make(tenant, fields.chat, pick).pipe(Effect.catchTag("ChatTaken", () => refuse("chat_taken")))
      return jsonAnswer({ chat })
    }))
}
