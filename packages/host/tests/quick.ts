// The hosted entry with short pauses of a chat's load again, for the case of
// hosted.test.ts on compactions that the store cannot keep: the entry's own
// `run`. The pauses are 50 ms at first, 200 ms at the most, and 3 s, not 10
// minutes, after 5 paid losses in a row; the counts are the host's own.

import { run, SEAMS } from "../src/main.ts"

run(process.argv, { ...SEAMS, again: { first: 50, most: 200, long: 3_000 } })
