import { createHmac } from 'node:crypto'

// Registration names contain at most ten characters. Match literal substrings
// without storing plaintext or opening every document during a directory search.
export function nameToken(tenant: string, part: string) {
  const key = Buffer.from(process.env.BP_DOCUMENT_KEY ?? '', 'base64')
  if (key.length !== 32) return null
  return createHmac('sha256', key)
    .update(JSON.stringify(['directory-v1', tenant, part]))
    .digest('hex')
}

export function nameTokens(tenant: string, name: string) {
  const chars = [...name]
  const tokens = new Set<string>()
  for (let i = 0; i < chars.length; i++)
    for (let j = i + 1; j <= chars.length; j++) {
      const token = nameToken(tenant, chars.slice(i, j).join(''))
      if (!token) throw Error('DIRECTORY_KEY_REQUIRED')
      tokens.add(token)
    }
  return [...tokens]
}
