// The credentials from AWS Secrets Manager
// ========================================
// An implementation of `Credentials` (`@everchat/mariadb/config`): the user
// and the password of the store's connections, from one secret of AWS
// Secrets Manager. `secretCredentials({ id, region })` is its layer. Each
// `get` reads the secret's current version (`AWSCURRENT`), so a rotation
// is seen at the next one; the store decides when to read
// (`packages/mariadb/src/logins.ts`), and bounds the time of a read.
//
// The secret is a text of JSON with `username` and `password`, each a text
// that is not empty, as RDS writes it; its other fields (`engine`, `host`,
// `port`, ...) are ignored: the config names the server.
//
// Who may read it: the SDK's default chain of credentials finds AWS's own
// (a role of a task or of a machine, the environment, a profile). With no
// `region`, the SDK takes `AWS_REGION` or the profile's.
//
// A failure is a `CredentialsFailed` that says what to look at, by the
// error's name alone (`AccessDeniedException`), never by the SDK's text or
// the secret's: that text can name an account and a role.
//
// No other package imports the SDK (`tools/graph.ts`). The tests give a
// client of their own in the SDK's place: no test sends a request to AWS.

import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager"
import { Effect, Layer, Redacted, Schema } from "effect"
import { Credentials, CredentialsFailed } from "@everchat/mariadb/config"

// The secret to read: its name or its ARN, and its region.
export interface Secret {
  readonly id: string
  readonly region?: string | undefined
}

// The part of the SDK's client that this module uses.
export interface Client {
  readonly send: (command: GetSecretValueCommand, options: { readonly abortSignal: AbortSignal }) => Promise<{ readonly SecretString?: string | undefined }>
  readonly destroy: () => void
}

// The SDK's own client, with its default chain of credentials. It sends
// nothing before the first read.
export const sdkClient = (region: string | undefined): Client => new SecretsManagerClient(region === undefined ? {} : { region })

const text = Schema.String.check(Schema.isMinLength(1))
const LoginJson = Schema.fromJsonString(Schema.Struct({ username: text, password: text }))

// Why a request failed: the error's name. The SDK's error of a region that
// nothing gives has no name of its own.
const why = (error: unknown): string => {
  if (!(error instanceof Error)) return "an error"
  if (error.message === "Region is missing") return "no region: the config gives none, and neither does AWS_REGION"
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : "an error"
}

export const secretCredentials = (secret: Secret, make: (region: string | undefined) => Client = sdkClient): Layer.Layer<Credentials> =>
  Layer.effect(
    Credentials,
    Effect.gen(function*() {
      const client = yield* Effect.acquireRelease(Effect.sync(() => make(secret.region)), (one) => Effect.sync(() => one.destroy()))
      const failed = (reason: string) => new CredentialsFailed({ reason: `the secret in AWS Secrets Manager: ${reason}` })
      return Credentials.of({
        get: Effect.gen(function*() {
          const answer = yield* Effect.tryPromise({
            try: (abortSignal) => client.send(new GetSecretValueCommand({ SecretId: secret.id }), { abortSignal }),
            catch: (error) => failed(why(error))
          })
          // The decode's own error may show the text: it goes nowhere.
          const login = yield* Schema.decodeUnknownEffect(LoginJson)(answer.SecretString).pipe(
            Effect.mapError(() => failed("it is no JSON text with username and password"))
          )
          return { user: login.username, password: Redacted.make(login.password) }
        })
      })
    })
  )
