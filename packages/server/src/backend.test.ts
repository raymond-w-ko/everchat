// The backend's functions and its token (docs/host.md, section 6): a new
// tenant's UUID; `makeBackendToken` and `verifyBackendToken`, with the
// reasons and the checks that differ from an access token's; and that
// neither check takes the other's token.

import { expect, test } from "bun:test"
import { Effect, Layer, Redacted } from "effect"
import { Mac, SecureRandom } from "effect/crypto"
import { type Jwk, Jws } from "effect/jose"
import { TestClock } from "effect/testing"
import * as backend from "./backend.ts"
import * as token from "./token.ts"

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// Made-up secrets, and a now in milliseconds: half a second into second `S`.
const SECRET = Redacted.make(Uint8Array.from({ length: 32 }, (_, i) => 3 * i + 1))
const OTHER = Redacted.make(Uint8Array.from({ length: 32 }, (_, i) => 200 - i))
const S = 1_800_000_000
const NOW = S * 1000 + 500
const TENANT = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a"
const CHAT = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c"

const at = <A, E>(effect: Effect.Effect<A, E>, now = NOW) =>
  Effect.runPromise(Effect.andThen(TestClock.setTime(now), effect).pipe(Effect.provide(TestClock.layer())))

// A token of any claims, signed with the secret.
const sign = (claims: unknown) =>
  Effect.runPromise(Effect.gen(function*() {
    const key = yield* Mac.key(Mac.hmacSha256, Redacted.value(SECRET))
    const jwk = { _tag: "SecretKey", algorithm: "HS256", kid: undefined, key } as Jwk.SecretKey<"HS256">
    return Redacted.value(yield* Jws.sign(new TextEncoder().encode(JSON.stringify(claims)), jwk, { typ: "JWT" }))
  }).pipe(Effect.provide(Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))))

// What a check makes of a token: its claims, or the failed check's number.
const checked = (verify: typeof token.verifyBackendToken | typeof token.verifyToken, text: string, secret = SECRET) =>
  Effect.runPromise(Effect.match(verify(secret, text, NOW) as Effect.Effect<unknown, token.TokenFailed>, { onFailure: (failed) => failed.check, onSuccess: (claims) => claims }))

test("makeTenant gives a new UUIDv4 in lower case at each call", () => {
  const tenants = Array.from({ length: 100 }, () => backend.makeTenant())
  for (const tenant of tenants) expect(tenant).toMatch(UUID_V4)
  expect(new Set(tenants).size).toBe(100)
})

test("the entry gives the token entry's makeToken, makeBackendToken and TokenRefused", () => {
  expect([backend.makeToken, backend.makeBackendToken, backend.TokenRefused]).toEqual([token.makeToken, token.makeBackendToken, token.TokenRefused])
})

test("makeBackendToken signs use, tenant and exp and no chats, and verifyBackendToken gives the tenant and exp back; another secret fails check 4", async () => {
  const made = await at(backend.makeBackendToken(SECRET, { tenant: TENANT, exp: S + 60 }))
  const [header, payload] = made.split(".").slice(0, 2).map((part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8")))
  expect([header, payload]).toEqual([{ alg: "HS256", typ: "JWT" }, { use: "backend", tenant: TENANT, exp: S + 60 }])
  expect(await checked(token.verifyBackendToken, made)).toEqual({ tenant: TENANT, exp: S + 60 })
  expect(await checked(token.verifyBackendToken, made, OTHER)).toBe(4)
})

test("the two tokens are apart: the backend's fails verifyToken at check 5, an access token fails verifyBackendToken at check 5", async () => {
  const own = await at(backend.makeBackendToken(SECRET, { tenant: TENANT, exp: S + 60 }))
  const browser = await at(backend.makeToken(SECRET, { tenant: TENANT, chats: [CHAT], exp: S + 60 }))
  expect(await checked(token.verifyToken, own)).toBe(5)
  expect(await checked(token.verifyBackendToken, browser)).toBe(5)
  expect(await checked(token.verifyToken, browser)).toEqual({ tenant: TENANT, chats: [CHAT], exp: S + 60 })
})

test("verifyBackendToken: a use of another text or none, a chats beside it, a tenant or an exp of a wrong form fail check 5; an exp that passed or is more than 10 minutes away fails check 6, an nbf after now check 7", async () => {
  const good = { use: "backend", tenant: TENANT, exp: S + 60 }
  const cases: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ["good", good, { tenant: TENANT, exp: S + 60 }],
    ["another claim is ignored", { ...good, iss: "backend" }, { tenant: TENANT, exp: S + 60 }],
    ["10 minutes", { ...good, exp: S + 600 }, { tenant: TENANT, exp: S + 600 }],
    ["another use", { ...good, use: "Backend" }, 5],
    ["a use of true", { ...good, use: true }, 5],
    ["no use", { tenant: TENANT, exp: S + 60 }, 5],
    ["chats", { ...good, chats: [CHAT] }, 5],
    ["empty chats", { ...good, chats: [] }, 5],
    ["no tenant", { use: "backend", exp: S + 60 }, 5],
    ["a tenant in upper case", { ...good, tenant: TENANT.toUpperCase() }, 5],
    ["no exp", { use: "backend", tenant: TENANT }, 5],
    ["a fraction", { ...good, exp: S + 60.5 }, 5],
    ["past", { ...good, exp: S }, 6],
    ["over 10 minutes", { ...good, exp: S + 601 }, 6],
    ["nbf after now", { ...good, nbf: S + 1 }, 7]
  ]
  const got = []
  for (const [name, claims] of cases) got.push([name, await checked(token.verifyBackendToken, await sign(claims))])
  expect(got).toEqual(cases.map(([name, , want]) => [name, want]))
})

test("makeBackendToken refuses what the host would: a tenant that is no UUID, then an exp that is not whole, past, or more than 10 minutes away", async () => {
  const reason = (claims: token.BackendClaims) => at(Effect.map(Effect.flip(backend.makeBackendToken(SECRET, claims)), (refused) => refused.reason))
  expect(await reason({ tenant: "acme", exp: S + 0.5 })).toBe("bad_uuid")
  expect(await reason({ tenant: TENANT, exp: S + 0.5 })).toBe("exp_not_whole")
  expect(await reason({ tenant: TENANT, exp: S })).toBe("exp_past")
  expect(await reason({ tenant: TENANT, exp: S + 601 })).toBe("exp_far")
})
