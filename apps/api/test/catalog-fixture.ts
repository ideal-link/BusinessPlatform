import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResourceScope } from '@ideal-link/contracts/shared'
import { startServer } from '../src/http/bootstrap.ts'

export async function checkCatalog(
  t: TestContext,
  {
    scope,
    actor,
    other,
    url,
  }: {
    scope: ResourceScope
    actor: string
    other: string
    url: string
  },
) {
  const dir = await mkdtemp(join(tmpdir(), 'bp-catalog-'))
  const app = await startServer(dir, 0)
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  const request = async (who: string, legacy = false, input?: unknown) => {
    const res = await fetch((await app.getUrl()) + (legacy ? '/api' : url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-demo': 'local' },
      body: JSON.stringify({ actor: who, input, op: legacy ? scope + 'Catalog' : undefined }),
    })
    return { status: res.status, ...(await res.json()) }
  }
  const normal = await request(actor)
  assert.equal(normal.status, 200)
  assert.equal(normal.value.scope, scope)
  assert.deepEqual(normal.value, (await request(actor, true)).value)
  for (const legacy of [true, false]) {
    assert.equal((await request(other, legacy)).error, 'SCOPE_FORBIDDEN')
    assert.equal((await request(actor, legacy, { scope })).error, 'INVALID_REQUEST')
  }
}
