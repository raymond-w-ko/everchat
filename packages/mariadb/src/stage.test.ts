// Tests of the text of the stage's error (stage.ts), with no server. The
// check itself runs on a server: `./mariadb.test.ts` (the store's layer),
// and the hosted entry's end to end, `packages/host/tests/hosted.test.ts`.

import { expect, test } from "bun:test"
import { WrongStage } from "./stage.ts"

test("a wrong stage's message is one line that names both stages, says when the database names none, and quotes and escapes a name that is not plain", () => {
  const after = ": this host does not work on it until an administrator changes the name in everchat_lease.stage"
  expect(new WrongStage({ wanted: "acme_qa", found: "acme_dev" }).message).toBe("the database is of the stage acme_dev, and the config's stage is acme_qa" + after)
  expect(new WrongStage({ wanted: "acme_qa", found: "" }).message).toBe("the database names no stage, and the config's stage is acme_qa" + after)
  expect(new WrongStage({ wanted: "acme_qa", found: "x\ny" }).message).toBe('the database is of the stage "x\\u000ay", and the config\'s stage is acme_qa' + after)
})
