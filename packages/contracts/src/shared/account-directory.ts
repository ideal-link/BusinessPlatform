import type { AccountSession } from './identity.js'

export type AccountMe<Post> = AccountSession<Post> | { demo: true }
export type ManagedUser = {
  user_id: string
  login: string
  roles: string[]
  owner: boolean
  employee: string | null
  enabled: boolean
  revision: number
  must_change: boolean
}
export type UserDirectory<Post> = {
  users: ManagedUser[]
  people: { id: string; name: string }[]
  posts: Post[]
}
type UserFields = {
  roles?: ('admin' | 'platform-admin' | 'product-admin')[]
  employee?: string | null
  enabled?: boolean
}
// Existing server requests retain their defaults. New clients must hold a revision.
export type UserChange = { login: string } & (
  | ({ action: 'create' } & UserFields)
  | ({ action: 'edit'; revision: number } & Required<UserFields>)
  | { action: 'reset'; revision: number }
)
export type UserChangeResult = { temporaryPassword: string | null }
