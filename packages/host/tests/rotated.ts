// The hosted entry with a client of the tests in the place of the SDK's of
// AWS Secrets Manager, for the case of hosted.test.ts on a password that
// changes: the entry's own `run`, whose credentials are `@everchat/aws`'s
// over that client. No request goes to AWS.
//
// The secret of the config (`login.aws.secret`) is a file's path here, and
// its text the secret's. Each read adds a line to that path with `.reads`
// after it. As the SDK's, the client gives nothing once it was closed.

import * as fs from "node:fs"
import { type Client, secretCredentials } from "@everchat/aws/credentials"
import { run, SEAMS } from "../src/main.ts"

const client = (): Client => {
  let closed = false
  return {
    send: async (command) => {
      if (closed) throw new Error("the client is closed")
      const file = String(command.input.SecretId)
      fs.appendFileSync(file + ".reads", "read\n")
      return { SecretString: fs.readFileSync(file, "utf8") }
    },
    destroy: () => {
      closed = true
    }
  }
}

run(process.argv, {
  ...SEAMS,
  credentials: (login) => {
    if (login === undefined) throw new Error("the case's config names no secret")
    return secretCredentials({ id: login.aws.secret, region: login.aws.region }, client)
  }
})
