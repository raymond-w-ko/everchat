// Worker thread
// =============
// The program of the sandbox's worker thread of the hosted entry
// (`./main.ts`): the QuickJS engine, and the channel to the functions (the
// adopted code, `packages/codemode/src/pi`). The sandbox starts one such
// thread for each program (`@everchat/codemode/thread`).
//
// The entry gives it to the stack (`./stack.ts`, `worker`) by its path next
// to `./main.ts`. The executable `everchat` has its own
// (`packages/local/src/worker.ts`, which says why it must be an entrypoint
// of the build); the hosted entry is not in the executable, and runs from
// the source.

import "@everchat/codemode/worker"
