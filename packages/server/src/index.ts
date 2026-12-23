// The `.` entry of `@everchat/server` (docs/host.md, section 1, the table of
// entries): each name of host.ts (`Host`, `Host.layer`, `HostOptions` and
// the errors of a message in), `serve`, the layer of the routes, and
// `serverOptions`, the numbers of the server that `serve` runs on (serve.ts);
// `LocalOptions`, the type of `serve`'s second argument, which turns on the
// page's routes R8 to R10, and `LocalRefused`, its error at the start
// (page.ts); and `withHealth`, for a caller that listens before it serves,
// with R13's path and the type of a host's health (health.ts).

export { type Health, HEALTH, withHealth } from "./health.ts"
export * from "./host.ts"
export { type LocalOptions, LocalRefused } from "./page.ts"
export { serve, serverOptions } from "./serve.ts"
