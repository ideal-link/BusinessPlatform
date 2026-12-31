import { defineModel, field } from './schema.ts'

// Private control-plane records live only in the shared registry. They never
// appear in discoverModels(), the tenant catalog or the module's model port.
const text = field.text
export const resource = defineModel({
  name: 'tenant_binding',
  classification: { kind: 'private', reason: 'Immutable provenance of a tenant and its initial grants' },
  versions: [{
    version: 1,
    add: {
      custodian: text(), application: text(), generation: field.integer(), resource_key: text(),
      tenant: text(), company: text(), plan_digest: text(), proof: text(),
    },
    indexes: ['resource_key', 'tenant', 'application'].map(k => ({ fields: [k], unique: true })),
  }],
})
export const member = defineModel({
  name: 'member_binding',
  classification: { kind: 'private', reason: 'Versioned identity links and revocation, not employee facts' },
  versions: [{
    version: 1,
    add: {
      custodian: text(), tenant: text(), account_ref: text(), person_ref: text(),
      binding: text(), revision: field.integer(),
      state: field.enum(['active', 'paused', 'removed']),
      live_account: text({ required: false }), live_person: text({ required: false }),
    },
    indexes: ['live_account', 'live_person'].map(k => ({ fields: ['tenant', k], unique: true })),
  }],
})
export const audit = defineModel({
  name: 'access_audit',
  classification: { kind: 'private', reason: 'Restricted authorization decisions without business payload' },
  versions: [{
    version: 1,
    add: {
      custodian: text(), trace_ref: text(), purpose: text(), origin: text(),
      outcome: field.enum(['success', 'rejected', 'rollback']),
    },
  }],
})
