import { randomUUID } from 'node:crypto'
import { SiteAccess } from '../apps/api/build/src/auth/iam.js'

// A fixture operator must have both menu permissions and an independent grant.
export async function openService(store, tenant, login, password, alias) {
  const iam = new SiteAccess(store)
  const { token } = await iam.run('platform', '', { action: 'login', login, password })
  const call = (action, data = {}) => iam.run('platform', token, { action, ...data })
  const { me } = await call('session')
  const [owner] = (await call('roles')).rows
  const { id, name, rights, version, count } = owner
  const role = { id, name, rights, version, count }
  const granted = new SiteAccess(
    store,
    undefined,
    (t, a, target) => t === tenant && a === me.account && target === 'product',
  )
  await iam.provision('platform', me.account, (await call('session')).version, ['frontend.view', 'frontend.edit'])
  try {
    return await granted.run('platform', token, {
      action: 'frontend.designate',
      target: 'product',
      userId: me.id,
      requestId: randomUUID(),
      version: 0,
      alias,
    })
  } finally {
    await call('role.edit', { ...role, version: version + 1 })
    await call('logout')
  }
}
