// What a backend in TypeScript needs to hand out chats (docs/host.md,
// section 6, "The backend's functions"). This entry,
// `@everchat/server/backend`, gives `makeTenant()`, a new tenant's UUID;
// `makeBackendToken`, the token of the backend's own requests; and
// `makeToken`, the access token of a browser: the same functions as the
// entry `@everchat/server/token`'s.
//
// It has no function that makes a chat: a chat is a write, which only the
// process that holds the lease may do, so the backend asks the host for it
// (R11, `POST /v1/chats`, newchat.ts).

export { makeBackendToken, makeToken, TokenRefused } from "./token.ts"

// A new tenant's UUID (a UUIDv4), in lower case. The tenant's row comes with
// its first chat.
export const makeTenant = (): string => crypto.randomUUID().toLowerCase()
