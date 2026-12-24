// The server opens one tenant handle. Request handlers receive only a post-bound
// client. The layer resolves membership and grants again on every operation.
import { schemas } from './data/operations/base-arrays.mjs';
import assert from 'node:assert/strict';
import { openDataLayer } from './data/service.mjs';

export async function openDatabase({ directory, tenant, organization, resume = false }) {
  assert.ok(organization, 'ORGANIZATION_REQUIRED');
  const layer = await openDataLayer({
    directory,
    tenant,
    resume,
    organization: structuredClone(organization),
  });
  return Object.freeze({
    organization: Object.freeze({
      definitions: () =>
        Object.entries(schemas).map(([key, [label, fields]]) => ({
          key,
          label,
          fields: { ...fields },
        })),
      snapshot: layer.organizationSnapshot,
      history: layer.organizationHistory,
      preview: (operator, cmd) => layer.editOrganization(operator, cmd, true),
      execute: (operator, cmd) => layer.editOrganization(operator, cmd, false),
    }),
    forActor({ userId, postId }) {
      const actor = Object.freeze({ tenant, userId, postId });
      layer.directory(actor);
      return Object.freeze({
        directory: () => layer.directory(actor),
        unitHistory: (arrayId, key, beforePolicy) =>
          layer.unitHistory(actor, arrayId, key, beforePolicy),
        catalog: async () => layer.catalog(actor),
        baseArrays: () => layer.baseArrays(actor),
        arrayDirectory: (version) => layer.arrayDirectory(actor, version),
        recordFact: (command) => layer.recordFact(actor, command),
        operate: (command) => layer.operate(actor, command),
        getMatter: (arrayId, number, version) => layer.getMatter(actor, arrayId, number, version),
        paymentTotals: (arrayId) => layer.paymentTotals(actor, arrayId),
        listOperations: (query) => layer.listOperations(actor, query),
        queryRows: (plan) => layer.queryRows(actor, plan),
        combine: (plan) => layer.combine(actor, plan),
      });
    },
    previewOrganization: layer.previewOrganization,
    publishOrganization: layer.publishOrganization,
    close: layer.close,
  });
}
