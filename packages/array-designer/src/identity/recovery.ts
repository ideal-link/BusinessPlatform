import type { AccountMe, Site, SiteCommand, SiteFrontend, SiteSession } from '@ideal-link/contracts/shared'
import type { SiteClient } from './client.js'

export function accountAccess<Post>(me: AccountMe<Post>, site: Site) {
  if ('demo' in me || me.mustChange)
    return { personal: false, workspace: false, backend: false, legacySSO: false }
  const { applications } = me
  const legacy = applications === undefined
  return {
    personal: me.personal === true,
    workspace: me.roles.includes('admin') || me.posts.length > 0,
    backend: legacy ? me.roles.includes(site + '-admin') : applications.includes(site),
    legacySSO: legacy && !!me.origins,
  }
}

type Confirmation = Extract<SiteCommand, { action: 'frontend.designate' }>
type Recovery =
  | { state: 'invalidated' }
  | { state: 'review'; snapshot: SiteFrontend }
  | { state: 'unchanged'; snapshot: SiteFrontend; original: Readonly<Confirmation> }

// A lost response can hide a successful write. Only return the original command
// for explicit confirmation if both the source and target still match.
export async function inspectDesignation(
  client: SiteClient,
  prior: SiteSession,
  command: Confirmation,
  signal?: AbortSignal,
): Promise<Recovery> {
  const original = Object.freeze({ ...command })
  const session = await client.send({ action: 'session' }, signal)
  if (original.expectedAccount !== prior.me.account || session.me.account !== prior.me.account ||
      session.version !== prior.version || !session.rights.includes('frontend.view'))
    return { state: 'invalidated' }
  const snapshot = await client.send({ action: 'frontends' }, signal)
  if (snapshot.target !== original.target) return { state: 'invalidated' }
  if (!snapshot.allowed || !session.rights.includes('frontend.edit') ||
      snapshot.version !== original.version || snapshot.current?.id === original.userId)
    return { state: 'review', snapshot }
  return { state: 'unchanged', snapshot, original }
}
