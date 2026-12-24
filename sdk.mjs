// The server opens one tenant handle. Request handlers receive only a post-bound
// client. The layer resolves membership and grants again on every operation.
import assert from 'node:assert/strict';
import { openDataLayer } from './data/service.mjs';

export async function openDatabase({ directory, tenant, organization }) {
  assert.ok(organization, 'ORGANIZATION_REQUIRED');
  const layer = await openDataLayer({
    directory,
    tenant,
    organization: structuredClone(organization),
  });
  return Object.freeze({
    forActor({ userId, postId }) {
      const actor = Object.freeze({ tenant, userId, postId });
      layer.directory(actor);
      return Object.freeze({
        directory: () => layer.directory(actor),
        unitHistory: (arrayId, key, beforePolicy) =>
          layer.unitHistory(actor, arrayId, key, beforePolicy),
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
