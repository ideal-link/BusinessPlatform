import { randomBytes } from 'node:crypto'

export const people = ['one', 'two']
export const prefix = 'check' + randomBytes(10).toString('hex')
export function planFor(key) {
  return {
    application: key, generation: 1, resourceKey: 'resource-' + key, planDigest: 'digest-' + key,
    tenant: prefix + '_' + key, companyId: 'company' + key, credit: '12345678901234567' + key,
    organization: {
      version: 1, company: { id: 'company' + key, name: 'Company' },
      departments: [{ id: 'root', name: 'Root' }],
      people: people.map(id => ({ id, name: id })),
      posts: people.map(id => ({ id: 'post' + id, name: id, department: 'root' })),
      appointments: people.map(user => ({ user, post: 'post' + user, from: '2020-01-01T00:00:00.000Z' })),
      organizationManagers: ['postone', 'posttwo'], arrays: [],
    },
    links: people.map((person, i) => ({ person, account: i ? 'personB' : 'personA', binding: 'v1' })),
  }
}
