`packages/aws/` (`@everchat/aws`): what a hosted deployment may use of AWS.
Today that is one thing: the login of the store on MariaDB from AWS Secrets
Manager. A deployment outside AWS uses nothing of it. The root `AGENTS.md`
holds the rules for every file.

## Files and entries

- `./credentials` (`packages/aws/src/credentials.ts`):
  `secretCredentials({ id, region }, make?)`, the layer of `Credentials`
  (`@everchat/mariadb/config`) over one secret. Its head says the rules.
  `Client` is the part of the SDK's client that it uses, and `sdkClient`
  makes the SDK's own; a test gives another `make`. Its tests:
  `src/credentials.test.ts`, with a client of the tests: no test sends a
  request to AWS.

## The secret

- **Its form.** A text of JSON with `username` and `password`, each a text
  that is not empty: the form that RDS writes. Its other fields are
  ignored, `host` and `dbname` too: the host's config names the server and
  the schema.
- **When it is read.** Each `get` is one request (`GetSecretValue`), for the
  secret's current version (`AWSCURRENT`), with no cache. The store decides
  when: at the start, and when the server refuses the login
  (`packages/mariadb/AGENTS.md`, "A password that changes"). The scope of
  the layer closes the client, so a host builds it for its whole life.
- **Who may read it.** The SDK's default chain of credentials: the role of
  an ECS task, of a machine or of a pod, the environment, or a profile. That
  role needs `secretsmanager:GetSecretValue` on the secret, and
  `kms:Decrypt` when the secret has a key of the customer. On ECS it is the
  task's role, not the execution role. With no `region` in the config, the
  SDK takes `AWS_REGION` or the profile's.
- **A failure** is a `CredentialsFailed` with the error's name alone
  (`AccessDeniedException`, `ResourceNotFoundException`), or that the
  secret has not the form. The SDK's text goes nowhere: it can name an
  account and a role. The secret's text goes nowhere either.

## Its imports

Its files import `effect`, the SDK and the config's file of
`@everchat/mariadb`, which holds the interface, and no built-in module
(`tools/graph.ts`, the row of `@everchat/aws`). Only `@everchat/host`
imports the package, and only when its config names a secret (an import at
that moment). No other package imports the SDK.

The SDK, `@aws-sdk/client-secrets-manager` 3.1187.0, brings 24 packages into
`bun.lock`, itself among them. None has an install script or native code:

| Package | Version | Licence |
| --- | --- | --- |
| `@aws-sdk/client-secrets-manager` | 3.1187.0 | Apache-2.0 |
| `@aws-sdk/core` | 3.981.3 | Apache-2.0 |
| `@aws-sdk/credential-provider-env` | 3.972.87 | Apache-2.0 |
| `@aws-sdk/credential-provider-http` | 3.972.90 | Apache-2.0 |
| `@aws-sdk/credential-provider-ini` | 3.973.34 | Apache-2.0 |
| `@aws-sdk/credential-provider-login` | 3.972.95 | Apache-2.0 |
| `@aws-sdk/credential-provider-node` | 3.972.101 | Apache-2.0 |
| `@aws-sdk/credential-provider-process` | 3.972.87 | Apache-2.0 |
| `@aws-sdk/credential-provider-sso` | 3.973.31 | Apache-2.0 |
| `@aws-sdk/credential-provider-web-identity` | 3.972.93 | Apache-2.0 |
| `@aws-sdk/nested-clients` | 3.998.6 | Apache-2.0 |
| `@aws-sdk/signature-v4-multi-region` | 3.996.53 | Apache-2.0 |
| `@aws-sdk/token-providers` | 3.1185.0 | Apache-2.0 |
| `@aws-sdk/types` | 3.975.2 | Apache-2.0 |
| `@aws-sdk/xml-builder` | 3.972.44 | Apache-2.0 |
| `@aws/lambda-invoke-store` | 0.3.0 | Apache-2.0 |
| `@smithy/core` | 3.42.0 | Apache-2.0 |
| `@smithy/credential-provider-imds` | 4.6.0 | Apache-2.0 |
| `@smithy/fetch-http-handler` | 5.8.1 | Apache-2.0 |
| `@smithy/node-http-handler` | 4.14.2 | Apache-2.0 |
| `@smithy/signature-v4` | 5.7.6 | Apache-2.0 |
| `@smithy/types` | 4.21.0 | Apache-2.0 |
| `bowser` | 2.15.1 | MIT |
| `tslib` | 2.9.1 | 0BSD |

## Its check

The scoped check of the package (the root `AGENTS.md`, "Checks"):
`just scoped packages/aws/src/credentials.test.ts`. The login from a secret
in a host that runs, over a fake client:
`packages/host/tests/hosted.test.ts`.
