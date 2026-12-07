// Worker thread
// =============
// The program of a sandbox's worker thread, for a program that runs the
// stack from the source (the hosted entry, `@everchat/host`, and the
// tests): the QuickJS engine, and the channel to the functions (the adopted
// code, `packages/codemode/src/pi`). The sandbox starts one such thread for
// each program (`@everchat/codemode/thread`).
//
// Such a program gives it to the stack by `WORKER` (`./stack.ts`). The
// executable `everchat` has its own (`packages/local/src/worker.ts`, which
// says why it must be an entrypoint of the build); the hosted entry is not
// in the executable.

import "@everchat/codemode/worker"
