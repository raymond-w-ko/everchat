// Tests of the credentials from AWS Secrets Manager (credentials.ts), with
// a client of the tests in the SDK's place: no request goes to AWS.

import { expect, test } from "bun:test"
import { Effect, Fiber, Redacted, Result } from "effect"
import { Credentials } from "@everchat/mariadb/config"
import { type Client, secretCredentials } from "./credentials.ts"

const SECRET = { id: "acme_dev/everchat", region: "eu-west-1" }
const PASSWORD = "pw-" + crypto.randomUUID()
const rds = (password: string) =>
  JSON.stringify({ engine: "mariadb", host: "db.acme.test", port: 3306, username: "everchat", password, dbInstanceIdentifier: "acme" })

// A client that answers with `answer`, and what it was asked.
const fake = (answer: () => Promise<{ SecretString?: string }>) => {
  const seen = { region: [] as Array<string | undefined>, asked: [] as Array<unknown>, destroyed: 0 }
  const make = (region: string | undefined): Client => {
    seen.region.push(region)
    return {
      send: (command) => {
        seen.asked.push(command.input)
        return answer()
      },
      destroy: () => {
        seen.destroyed += 1
      }
    }
  }
  return { seen, make }
}

// Runs `body` with the credentials of `secret` over `make`.
const run = <A, E>(make: (region: string | undefined) => Client, body: (credentials: typeof Credentials.Service) => Effect.Effect<A, E>, secret: { id: string; region?: string } = SECRET) =>
  Effect.runPromise(Effect.scoped(Effect.flatMap(Credentials, body).pipe(Effect.provide(secretCredentials(secret, make)))))

test("the user and the password of the secret, as RDS writes it; each get reads it again; one client in the given region, or in none, closed at the end", async () => {
  let password = "the first"
  const { seen, make } = fake(async () => ({ SecretString: rds(password) }))
  const got = await run(make, (credentials) =>
    Effect.gen(function*() {
      const first = yield* credentials.get
      password = "the second"
      const second = yield* credentials.get
      return [first, second].map((login) => [login.user, Redacted.value(login.password)])
    }))
  expect(got).toEqual([["everchat", "the first"], ["everchat", "the second"]])
  expect(seen).toEqual({ region: ["eu-west-1"], asked: [{ SecretId: SECRET.id }, { SecretId: SECRET.id }], destroyed: 1 })
  await run(make, (credentials) => credentials.get, { id: SECRET.id })
  expect(seen.region).toEqual(["eu-west-1", undefined])
})

test("a failure says why by the error's name, with nothing of the SDK's text, of the secret's id or of the secret", async () => {
  const named = (name: string, message: string) => Object.assign(new Error(message), { name })
  const answers: ReadonlyArray<() => Promise<{ SecretString?: string }>> = [
    () => Promise.reject(named("AccessDeniedException", `User: arn:aws:sts::123456789012:assumed-role/x is not authorized on ${SECRET.id}`)),
    () => Promise.reject(named("a name\nwith a line", PASSWORD)),
    () => Promise.reject(new Error("Region is missing")),
    () => Promise.reject(PASSWORD),
    async () => ({}),
    async () => ({ SecretString: PASSWORD }),
    async () => ({ SecretString: JSON.stringify({ user: "everchat", password: PASSWORD }) }),
    async () => ({ SecretString: JSON.stringify({ username: "everchat", password: { is: PASSWORD } }) }),
    async () => ({ SecretString: rds("") })
  ]
  const lines: Array<string> = []
  for (const answer of answers) {
    const got = await run(fake(answer).make, (credentials) => Effect.result(credentials.get))
    if (Result.isSuccess(got)) throw new Error("it did not fail")
    for (const text of [String(got.failure), JSON.stringify(got.failure), Bun.inspect(got.failure, { depth: 12 })]) {
      for (const hidden of [PASSWORD, "123456789012", SECRET.id]) expect(text).not.toContain(hidden)
    }
    lines.push(got.failure.message.replace("the credentials of the store on MariaDB could not be read: the secret in AWS Secrets Manager: ", ""))
  }
  const form = "it is no JSON text with username and password"
  expect(lines).toEqual(["AccessDeniedException", "an error", "no region: the config gives none, and neither does AWS_REGION", "an error", form, form, form, form, form])
})

test("an interrupted read stops its request: the signal that the client got is aborted", async () => {
  const asked = Promise.withResolvers<AbortSignal>()
  const make = (): Client => ({
    send: (_, { abortSignal }) => {
      asked.resolve(abortSignal)
      return new Promise(() => {})
    },
    destroy: () => {}
  })
  const aborted = await run(make, (credentials) =>
    Effect.gen(function*() {
      const read = yield* Effect.forkChild(credentials.get)
      const signal = yield* Effect.promise(() => asked.promise)
      yield* Fiber.interrupt(read)
      return signal.aborted
    }))
  expect(aborted).toBe(true)
})
