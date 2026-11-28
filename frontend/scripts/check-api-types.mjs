// Compares src/api/types.ts with the backend's live OpenAPI schema.
//
// For every field of every schema the frontend uses it checks:
//   - the field exists on both sides (and nothing extra on the TS side),
//   - the value kind matches (string, number, boolean, object, array<T>, a named
//     schema, or an enum),
//   - nullability matches (an OpenAPI null member corresponds to `| null` in TS).
//
// Required-ness is not compared. The backend's defaulted fields are always
// present in responses, so the TS side marks them required.
//
// Usage (backend must be running): node scripts/check-api-types.mjs [openapi-url]
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const url = process.argv[2] ?? 'http://localhost:8000/openapi.json'
const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'src', 'api', 'types.ts'), 'utf8')

// Schemas the frontend depends on. Each one must exist in both places.
const SCHEMAS = [
  'SlotOut',
  'BookingCreate',
  'BookingOut',
  'BookingCancel',
  'ShrineEventOut',
  'HeritageOut',
  'ChatRequest',
  'ChatTurn',
  'Citation',
  'Passage',
  'ChatResponse',
]

/** Parse `export interface X [extends Y] { ... }` blocks into field -> type text. */
function parseInterfaces(text) {
  const out = {}
  const re = /export interface (\w+)(?: extends (\w+))? \{([\s\S]*?)\n\}/g
  let m
  while ((m = re.exec(text))) {
    const fields = {}
    for (const line of m[3].split('\n')) {
      const f = line.match(/^\s+(\w+)(\?)?:\s*(.+?)\s*(?:\/\/.*)?$/)
      if (f) fields[f[1]] = f[3]
    }
    out[m[1]] = { fields, extends: m[2] }
  }
  return out
}

/** Parse `export type X = 'a' | 'b'` aliases into their literal values. */
function parseLiteralAliases(text) {
  const out = {}
  for (const m of text.matchAll(/export type (\w+) = ((?:'[^']+'\s*\|?\s*)+)/g)) {
    out[m[1]] = [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1])
  }
  return out
}

/** Map a TS type text to a set of comparable kinds plus nullability. */
function kindsOfTs(typeText, aliases) {
  const members = typeText.split('|').map((s) => s.trim())
  const nullable = members.includes('null')
  const kinds = new Set()
  for (const member of members) {
    if (member === 'null') continue
    if (member === 'string' || member === 'number' || member === 'boolean') kinds.add(member)
    else if (member.startsWith('Record<')) kinds.add('object')
    else if (/^(\w+)\[\]$/.test(member)) {
      const item = member.slice(0, -2)
      kinds.add(`array<${item === 'unknown' ? 'unknown' : item}>`)
    } else if (member === 'unknown[]') kinds.add('array<unknown>')
    else if (aliases[member]) kinds.add('enum')
    else kinds.add(member) // a named interface
  }
  return { kinds, nullable }
}

/** Map an OpenAPI property schema to the same kinds. Returns null if it can't be read. */
function kindsOfOpenApi(prop) {
  const members = prop.anyOf ?? [prop]
  const nullable = members.some((m) => m.type === 'null')
  const kinds = new Set()
  for (const m of members) {
    if (m.type === 'null') continue
    if (m.$ref) kinds.add(m.$ref.split('/').pop())
    else if (m.enum) kinds.add('enum')
    else if (m.type === 'string') kinds.add('string')
    else if (m.type === 'integer' || m.type === 'number') kinds.add('number')
    else if (m.type === 'boolean') kinds.add('boolean')
    else if (m.type === 'object') kinds.add('object')
    else if (m.type === 'array') {
      const item = m.items ?? {}
      if (item.$ref) kinds.add(`array<${item.$ref.split('/').pop()}>`)
      else if (item.type === 'string') kinds.add('array<string>')
      else kinds.add('array<unknown>')
    } else return null
  }
  return { kinds, nullable }
}

const ts = parseInterfaces(source)
const aliases = parseLiteralAliases(source)
const spec = await (await fetch(url)).json()
const schemas = spec.components.schemas

let failures = 0
const check = (ok, msg) => {
  if (!ok) failures++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${msg}`)
}

function sameSet(a, b) {
  return a.size === b.size && [...a].every((x) => b.has(x))
}

for (const name of SCHEMAS) {
  if (!ts[name]) {
    check(false, `${name}: missing from types.ts`)
    continue
  }
  const schema = schemas[name]
  if (!schema) {
    check(false, `${name}: missing from OpenAPI`)
    continue
  }

  // Interface fields, including those inherited through `extends`.
  const tsFields = { ...(ts[name].extends ? ts[ts[name].extends].fields : {}), ...ts[name].fields }
  const apiProps = schema.properties ?? {}

  const missing = Object.keys(apiProps).filter((f) => !(f in tsFields))
  const extra = Object.keys(tsFields).filter((f) => !(f in apiProps))
  check(missing.length === 0 && extra.length === 0,
    `${name}: field names${missing.length ? `; missing in TS: ${missing}` : ''}${extra.length ? `; extra in TS: ${extra}` : ''}`)

  for (const field of Object.keys(apiProps)) {
    if (!(field in tsFields)) continue
    const api = kindsOfOpenApi(apiProps[field])
    const tsType = kindsOfTs(tsFields[field], aliases)
    if (!api) {
      check(false, `${name}.${field}: unsupported OpenAPI shape ${JSON.stringify(apiProps[field])}`)
      continue
    }
    const kindsMatch = sameSet(api.kinds, tsType.kinds)
    const nullMatch = api.nullable === tsType.nullable
    check(kindsMatch && nullMatch,
      `${name}.${field}: OpenAPI ${[...api.kinds].join('|')}${api.nullable ? '|null' : ''} vs TS ${tsFields[field]}`)
  }
}

// The chat mode literals must be the same set on both sides.
const modeSchema = schemas.ChatResponse.properties.mode
const apiModes = (modeSchema.enum ?? modeSchema.anyOf?.flatMap((s) => s.enum ?? []) ?? []).slice().sort()
const tsModes = (aliases.ChatMode ?? []).slice().sort()
check(JSON.stringify(apiModes) === JSON.stringify(tsModes), `ChatMode literals: OpenAPI ${JSON.stringify(apiModes)} vs TS ${JSON.stringify(tsModes)}`)

console.log(failures === 0 ? '\nAll API types match the backend.' : `\n${failures} mismatch(es).`)
process.exit(failures === 0 ? 0 : 1)
