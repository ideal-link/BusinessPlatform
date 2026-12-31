import assert from 'node:assert/strict'
import type { ModuleData } from '../src/data/data.module.ts'
import type { Grant } from '../src/auth/grants.ts'
import type { Model } from '../src/data/schema.ts'

// Called by an already authorized server handler. The feature supplies its
// own private model and stable command key. No SDK or tenant handle escapes.
export function initialize(data: ModuleData, grant: Grant, requestId: string,
  marker: Model, people: string[], deadline: number) {
  assert(data.account, 'ACCOUNT_TRANSACTIONS_DISABLED')
  return data.account.atomic(grant, { requestId, input: { people, deadline } }, async (tx, input) => {
    assert(tx.tenant, 'TENANT_CREATION_FORBIDDEN')
    const row = await tx.model(marker).create({ handler: grant.id, status: 'pending' })
    tx.fence(input.deadline, {})
    await tx.tenant.reserve()
    await tx.tenant.initialize()
    for (const person of input.people) await tx.tenant.link(person)
    const receipt = await tx.tenant.authorize()
    // A condition miss here also rolls back the initial organization and links.
    await tx.model(marker).update(row, { status: 'pending' }, { status: 'done' })
    return { row, receipt }
  })
}
