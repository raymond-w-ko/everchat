// The form of a JSON body, for the routes that take one (R1, R10, R11): its
// content type, and an object with exactly the fields that the route names.

import type { HttpServerRequest } from "effect/http"

// `application/json`, and at most a parameter `charset=utf-8`.
const JSON_TYPE = /^application\/json\s*(?:;\s*charset\s*=\s*(?:utf-8|"utf-8")\s*)?$/i

// Whether the request says that its body is JSON in UTF-8.
export const isJson = (request: HttpServerRequest.HttpServerRequest): boolean => JSON_TYPE.test(request.headers["content-type"] ?? "")

// `value` when it is an object with the fields `names` and no other, else
// undefined.
export const fieldsOf = <Name extends string>(value: unknown, names: ReadonlyArray<Name>): Readonly<Record<Name, unknown>> | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  if (Object.keys(value).length !== names.length || !names.every((name) => Object.hasOwn(value, name))) return undefined
  return value as Readonly<Record<Name, unknown>>
}

// The fields `names` of a body: UTF-8, JSON, and an object with those fields
// and no other; else undefined.
export const bodyFields = <Name extends string>(body: Uint8Array, names: ReadonlyArray<Name>): Readonly<Record<Name, unknown>> | undefined => {
  try {
    return fieldsOf(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)), names)
  } catch {
    return undefined
  }
}
