// The names of the environment's secrets
// ======================================
// The variables of the environment that hold a secret of EverChat's, in one
// place: the local program and the hosted entry each read their own by
// these names, and a command of the shell gets none of them, also not one of
// the other entry's that a person has in the same environment. A new variable
// that holds a secret is a line here, and it is in `SECRETS`.

// The inference gateway's address and key.
export const URL_VARIABLE = "EVERCHAT_GATEWAY_URL"
export const KEY_VARIABLE = "EVERCHAT_GATEWAY_KEY"

// The hosted entry's: the store's login, the secret of the tokens, and the
// key of its provider.
export const USER_VARIABLE = "EVERCHAT_MARIADB_USER"
export const PASSWORD_VARIABLE = "EVERCHAT_MARIADB_PASSWORD"
export const SECRET_VARIABLE = "EVERCHAT_HOST_SECRET"
export const PROVIDER_VARIABLE = "EVERCHAT_PROVIDER_KEY"

// All of them: what no process that EverChat starts gets by itself.
export const SECRETS: ReadonlySet<string> = new Set([
  URL_VARIABLE,
  KEY_VARIABLE,
  USER_VARIABLE,
  PASSWORD_VARIABLE,
  SECRET_VARIABLE,
  PROVIDER_VARIABLE
])
