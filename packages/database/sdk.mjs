// The server opens one tenant handle. Request handlers receive only a post-bound
// client. The layer resolves membership and grants again on every operation.
import { bindContext, subscriptionHost } from './data/operations/events.mjs';
import { schemas as baseSchemas } from './data/operations/base-arrays.mjs';
import assert from 'node:assert/strict';
import { openDataLayer } from './data/service.mjs';

export { migrateSqlite } from './migrate.mjs';
export async function openDatabase({
  directory,
  postgresUrl,
  requireExisting = false,
  tenant,
  organization,
  schemas,
  resume = false,
}) {
  assert.ok(organization, 'ORGANIZATION_REQUIRED');
  assert.ok((directory === undefined) !== (postgresUrl === undefined), 'INVALID_STORAGE');
  const company = organization.company?.id;
  const layer = await openDataLayer({
    directory,
    postgresUrl,
    requireExisting,
    schemas,
    tenant,
    resume,
    organization: structuredClone(organization),
  });
  return Object.freeze({
    storage: Object.freeze({
      engine: postgresUrl === undefined ? 'sqlite' : 'postgres',
      initialized: layer.initialized(),
    }),
    resources: Object.freeze({
      catalog: layer.resourceCatalog,
      execute: async (scope, command, request) => {
        assert.ok(
          request === undefined || (typeof request?.adminId === 'string' && request.adminId.trim()),
          'INVALID_REQUEST_CONTEXT',
        );
        const ctx = bindContext(request, tenant, company, {
          adminId: request?.adminId ?? 'system',
        });
        return layer.resourceExecute(scope, command, ctx);
      },
    }),
    organization: Object.freeze({
      definitions: () =>
        Object.entries(baseSchemas).map(([key, [label, fields]]) => ({
          key,
          label,
          fields: { ...fields },
        })),
      snapshot: layer.organizationSnapshot,
      history: layer.organizationHistory,
      preview: (operator, cmd) => layer.editOrganization(operator, cmd, true),
      execute: async (operator, cmd, request) =>
        layer.editOrganization(
          operator,
          cmd,
          false,
          request === undefined ? undefined : bindContext(request, tenant, company, operator),
        ),
    }),
    forActor({ userId, postId }, context) {
      const request =
        context === undefined
          ? undefined
          : bindContext(context, tenant, company, { userId, postId });
      const actor = Object.freeze({ tenant, userId, postId });
      layer.directory(actor);
      return Object.freeze({
        model(owner, model) {
          const call = (op, input) => layer.modelOperation(actor, owner, model, op, input);
          return Object.freeze({
            create: (values) => call('create', { values }),
            list: (where, page) => call('list', { where, page }),
            update: (id, where, values) => call('update', { id, where, values }),
          });
        },
        moduleHistory: (query) => layer.moduleHistory(actor, query),
        directory: () => layer.directory(actor),
        unitHistory: (arrayId, key, beforePolicy) =>
          layer.unitHistory(actor, arrayId, key, beforePolicy),
        catalog: async () => layer.catalog(actor),
        baseArrays: () => layer.baseArrays(actor),
        arrayDirectory: (version) => layer.arrayDirectory(actor, version),
        recordFact: (command) => layer.recordFact(actor, command, request),
        operate: (command) => layer.operate(actor, command, request),
        getMatter: (arrayId, number, version) => layer.getMatter(actor, arrayId, number, version),
        paymentTotals: (arrayId) => layer.paymentTotals(actor, arrayId),
        listOperations: (query) => layer.listOperations(actor, query),
        queryRows: (plan) => layer.queryRows(actor, plan),
        combine: (plan) => layer.combine(actor, plan),
      });
    },
    previewOrganization: layer.previewOrganization,
    publishOrganization: async (policy, request) => {
      if (request !== undefined)
        assert.ok(
          typeof request?.adminId === 'string' && request.adminId.trim(),
          'INVALID_REQUEST_CONTEXT',
        );
      return layer.publishOrganization(
        policy,
        request === undefined
          ? undefined
          : bindContext(request, tenant, company, { adminId: request.adminId }),
      );
    },
    ...subscriptionHost(layer),
  });
}
