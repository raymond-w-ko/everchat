// The secrets of a connection
// ===========================
// What a server knows of its caller and nobody else may read: the key that
// the caller sends it. The caller names each one (`Server.secrets` of
// client.ts); nothing here guesses. A server may repeat one, by a fault or
// on purpose, so the client asks this file before a text or a value of the
// server's goes on: to a program, to the model, to a chat or to a log.
//
// - In a text, a secret is taken out, and `TAKEN` stands in its place. One
//   of fewer than `SHORT` characters is not: it may be a part of any word,
//   and what is left would say where it was. A text that holds one is
//   refused whole.
// - In a value of JSON, each text is such a text. A secret in a key of an
//   object, or in a number, a boolean or null, refuses the value: to change
//   it there would make another value of it. In a schema, a keyword is the
//   protocol's word and no secret, but only where it stands as a keyword: the
//   name of a property, and each key inside data (`const`), is the server's
//   (`Words`).
//
// A secret is found as it was given. So these are not found: one in another
// encoding (base64, percent escapes, JSON inside a text when the secret has
// a quote or a backslash), one that is cut in two, and the first digits of
// one that is a long number inside a longer one (JSON's numbers keep 17).

// The least characters of a secret that can be taken out of a text.
export const SHORT = 8

// What stands in a secret's place. Not longer than the shortest secret that
// it replaces: no text grows, so no bound that was checked before is passed.
export const TAKEN = "[secret]"

// What stands for a text that is refused, where one must stand.
export const HELD = "[a text that holds a secret, not shown]"

// The keywords of a schema. `names`: those whose value is an object with a
// key for each name that the server chose, and a schema (or a list of names)
// at each. `data`: those whose value is data, with no keyword in it at any
// depth. Every other keyword has schemas in it, or no object.
export interface Words {
  readonly keywords: ReadonlySet<string>
  readonly names: ReadonlySet<string>
  readonly data: ReadonlySet<string>
}

export interface Secrets {
  // The text with the secrets taken out, or undefined when it is refused.
  readonly text: (text: string) => string | undefined
  // The same in each text of an object or a list of JSON, in its place; false
  // when it is refused, and it may then be changed in part. With `words` it is
  // a schema (or a list of them), whose keywords do not count; else it is data.
  readonly clean: (value: object, words?: Words) => boolean
  // Whether a value of JSON holds a secret anywhere, by the same rules.
  readonly holds: (value: unknown, words?: Words) => boolean
}

// What an object is: a schema, whose keys are keywords; an object with a key
// for each name; or data.
type At = "schema" | "names" | "data"

export const secretsOf = (given: ReadonlyArray<string>): Secrets => {
  // The longest first: a secret goes whole before one that is a part of it.
  const all = [...new Set(given)].filter((one) => one !== "").sort((a, b) => b.length - a.length)
  const long = all.filter((one) => one.length >= SHORT)
  const short = all.filter((one) => one.length < SHORT)
  const inText = (text: string) => all.some((one) => text.includes(one))
  // A number of JSON loses the digits past its 17th: the secret's own number
  // is compared too.
  const inOther = (value: unknown) => inText(String(value)) || (typeof value === "number" && all.some((one) => Number(one) === value))

  const text = (text: string): string | undefined => {
    if (!inText(text)) return text
    const parts = long.reduce<ReadonlyArray<string>>((parts, one) => parts.flatMap((part) => part.split(one)), [text])
    return short.some((one) => parts.some((part) => part.includes(one))) ? undefined : parts.join(TAKEN)
  }

  // Each value of `root` that is no object and no list, with its place. No
  // recursion: a value may be nested as deep as the answer's bytes let it.
  // It stops when `visit` says so, and gives whether it did.
  const walk = (root: object, words: Words | undefined, visit: (at: Record<string, unknown>, key: string, value: unknown) => boolean): boolean => {
    const left: Array<readonly [object, At]> = [[root, words === undefined ? "data" : "schema"]]
    for (let next = left.pop(); next !== undefined; next = left.pop()) {
      const [at, is] = next
      const list = Array.isArray(at)
      for (const key of Object.keys(at)) {
        if (!list && !(is === "schema" && words?.keywords.has(key)) && inText(key)) return true
        const value = (at as Record<string, unknown>)[key]
        // A list is what the place is where it stands.
        const below = list || is === "data" ? is : is === "names" ? "schema" : words?.names.has(key) ? "names" : words?.data.has(key) ? "data" : "schema"
        if (typeof value === "object" && value !== null) left.push([value, below])
        else if (visit(at as Record<string, unknown>, key, value)) return true
      }
    }
    return false
  }

  return {
    text,
    clean: (root, words) =>
      all.length === 0 || !walk(root, words, (at, key, value) => {
        if (typeof value !== "string") return inOther(value)
        const left = text(value)
        // Never an assignment: a key may be `__proto__`.
        if (left !== undefined && left !== value) Object.defineProperty(at, key, { value: left, writable: true, enumerable: true, configurable: true })
        return left === undefined
      }),
    holds: (value, words) =>
      all.length > 0 && walk([value], words, (_at, _key, one) => typeof one === "string" ? inText(one) : inOther(one))
  }
}
