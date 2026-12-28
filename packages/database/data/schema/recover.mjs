import { BASE } from '../operations/models.mjs';

// Only immutable revisions that existed at the event time are evidence.
// Never fill an old row using the current roster. A tie with a later change
// or simultaneous appointments without a selected post is ambiguous.
function lookupHistory(rows) {
  const byKind = new Map(),
    users = new Map(),
    cutovers = new Set();
  for (const row of rows) {
    const { base_kind: kind, entity_key: id } = row;
    const { after, before } = JSON.parse(row.payload);
    const at = Date.parse(row.changed_at);
    if (row.kind !== 'initialize') cutovers.add(at);
    const key = kind === 'company' ? 'company' : kind + ':' + id;
    if (!byKind.has(key)) byKind.set(key, []);
    byKind.get(key).push({ at, after });
    if (kind === 'appointment') {
      const user = (after ?? before).user;
      if (!users.has(user)) users.set(user, new Set());
      users.get(user).add(key);
    }
  }
  return (row, prefix, a) => {
    const at = Date.parse(row[a.at]);
    if (!Number.isFinite(at) || cutovers.has(at) || at < Date.parse(row.created_at)) return {};
    const known = (key) => byKind.get(key)?.findLast((x) => x.at <= at);
    const company = known('company')?.after;
    if (!company) return {};
    const operator = a.at === 'created_at' && !a.subject;
    const user = operator ? row.created_by : a.subject ? row[a.subject] : null;
    if (!user) return {};
    const appointments = Array.from(users.get(user) ?? [], (key) => known(key)?.after).filter(
      (x) =>
        x &&
        Date.parse(x.from) <= at &&
        (!x.until || at < Date.parse(x.until)) &&
        (!operator || x.post === row.created_post),
    );
    if (appointments.length !== 1) return {};
    const post = known('post:' + appointments[0].post)?.after;
    const department = post && known('department:' + post.department)?.after;
    if (!department) return {};
    // The exact policy revision is unknown for an old message, so leave it null.
    return {
      [prefix + '_company']: company.id,
      [prefix + '_user']: user,
      [prefix + '_origin']: 'history',
      [prefix + '_post']: post.id,
      [prefix + '_post_name']: post.name,
      [prefix + '_department']: department.id,
      [prefix + '_department_name']: department.name,
    };
  };
}
export async function recoverAddresses(tx, tenant, table, mapping) {
  if (!(await tx(table).where({ organization_id: tenant }).first('id'))) return;
  const events = Object.entries(mapping.arrays);
  const select = new Set(['id', 'created_by', 'created_post', 'created_at']);
  for (const [, a] of events) {
    select.add(a.at);
    if (a.subject) select.add(a.subject);
  }
  const rows = await tx(BASE)
    .select('base_kind', 'entity_key', 'policy_version', 'changed_at', 'kind', 'payload')
    .where({ organization_id: tenant })
    .whereIn('base_kind', ['department', 'company', 'post', 'appointment'])
    .orderBy('policy_version');
  const lookup = lookupHistory(rows);
  let after = '';
  for (;;) {
    const batch = await tx(table)
      .select([...select])
      .where({ organization_id: tenant })
      .where('id', '>', after)
      .orderBy('id')
      .limit(100);
    for (const row of batch) {
      const patch = Object.assign({}, ...events.map(([name, a]) => lookup(row, name, a)));
      if (Object.keys(patch).length)
        await tx(table).where({ organization_id: tenant, id: row.id }).update(patch);
      after = row.id;
    }
    if (batch.length < 100) break;
  }
}
