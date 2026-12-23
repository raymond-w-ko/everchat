// A certificate authority and its server certificates, made in the process
// for one run of a test: no key is in the repository, and no `openssl` is
// needed. node:crypto makes and signs with keys but writes no certificate,
// so this module writes the few parts of X.509's DER that a TLS client
// checks: the names, the time (from an hour ago, for a day), the key, and
// of the extensions `basicConstraints` and `subjectAltName`.

import * as crypto from "node:crypto"

const der = (tag: number, ...parts: ReadonlyArray<Uint8Array>): Buffer => {
  const body = Buffer.concat(parts)
  const length = body.length < 0x80
    ? [body.length]
    : body.length < 0x100
    ? [0x81, body.length]
    : [0x82, body.length >> 8, body.length & 0xff]
  return Buffer.concat([Buffer.from([tag, ...length]), body])
}
const sequence = (...parts: ReadonlyArray<Uint8Array>) => der(0x30, ...parts)
const oid = (...bytes: ReadonlyArray<number>) => der(0x06, Buffer.from(bytes))
const time = (ms: number) => der(0x18, Buffer.from(new Date(ms).toISOString().replace(/[-:T]|\.\d+/g, "")))
const commonName = (name: string) => sequence(der(0x31, sequence(oid(0x55, 0x04, 0x03), der(0x0c, Buffer.from(name)))))
// An extension, critical: 2.5.29.`id`.
const extension = (id: number, value: Uint8Array) => sequence(oid(0x55, 0x1d, id), der(0x01, Buffer.from([0xff])), der(0x04, value))
// ecdsa-with-SHA256.
const ALGORITHM = sequence(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02))

const keys = () => crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })

const certificate = (o: { issuer: string; subject: string; key: crypto.KeyObject; by: crypto.KeyObject; extensions: ReadonlyArray<Uint8Array> }): string => {
  const now = Date.now()
  const signed = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), crypto.randomBytes(8)])),
    ALGORITHM,
    commonName(o.issuer),
    sequence(time(now - 3_600_000), time(now + 86_400_000)),
    commonName(o.subject),
    o.key.export({ type: "spki", format: "der" }),
    der(0xa3, sequence(...o.extensions))
  )
  const whole = sequence(signed, ALGORITHM, der(0x03, Buffer.from([0]), crypto.sign("sha256", signed, o.by)))
  return `-----BEGIN CERTIFICATE-----\n${whole.toString("base64").replace(/.{1,64}/g, "$&\n")}-----END CERTIFICATE-----\n`
}

// A new authority: its certificate, and `server(host)`, a certificate that
// names `host` alone, with its key. All as PEM.
export const authority = (name: string) => {
  const own = keys()
  const ca = certificate({ issuer: name, subject: name, key: own.publicKey, by: own.privateKey, extensions: [extension(0x13, sequence(der(0x01, Buffer.from([0xff]))))] })
  const server = (host: string) => {
    const pair = keys()
    const cert = certificate({ issuer: name, subject: host, key: pair.publicKey, by: own.privateKey, extensions: [extension(0x11, sequence(der(0x82, Buffer.from(host))))] })
    return { cert, key: String(pair.privateKey.export({ type: "pkcs8", format: "pem" })) }
  }
  return { ca, server }
}
