import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { JOURNAL, CURSOR } from './models.mjs';
import { plain } from '../units.mjs';

const valid = (value) => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,96}$/.test(value);

// A request identifies one attempt. Its ID is independent of the replayable
// business command ID. Authority always comes from the server-side handle.
export function bindContext(input, tenantId, companyId, principal) {
  const identity =
    principal.adminId !== undefined
      ? { adminId: principal.adminId }
      : { userId: principal.userId, postId: principal.postId };
  const expected = { tenantId, companyId, ...identity };
  if (input === undefined)
    return Object.freeze({ ...expected, requestId: randomUUID(), traceId: randomUUID() });
  assert.ok(
    plain(input) &&
      valid(input.traceId) &&
      valid(input.requestId) &&
      Object.keys(input).length === Object.keys(expected).length + 2 &&
      Object.entries(expected).every(([k, v]) => Object.hasOwn(input, k) && input[k] === v),
    'INVALID_REQUEST_CONTEXT',
  );
  return Object.freeze({ ...expected, requestId: input.requestId, traceId: input.traceId });
}

// This is separate from the legacy overtime outbox. Events are immutable;
// each durable in-process subscriber maintains its own contiguous watermark.
export function eventJournal({ db, one, find, tenant, clock, options }) {
  async function append(tx, companyId, principal, request, type, version, commandId, data) {
    const context = bindContext(request, tenant, companyId, principal);
    const last = await one(JOURNAL, {}, tx, { orderBy: [{ field: 'position_no', order: 'desc' }] });
    const sequence = (last?.position_no ?? 0) + 1;
    const event = {
      eventId: randomUUID(),
      sequence,
      schemaVersion: 1,
      type,
      at: clock().toISOString(),
      context,
      commandId,
      organizationVersion: version,
      data,
    };
    await db.insert(
      JOURNAL,
      {
        name: event.eventId,
        position_no: sequence,
        trace_key: context.traceId,
        body: JSON.stringify(event),
      },
      tx,
    );
  }
  async function read({ after = 0, limit = 50, traceId } = {}) {
    assert.ok(
      Number.isSafeInteger(after) &&
        after >= 0 &&
        Number.isSafeInteger(limit) &&
        limit >= 1 &&
        limit <= 100,
      'INVALID_PAGE',
    );
    assert.ok(traceId === undefined || valid(traceId), 'INVALID_TRACE_ID');
    const rows = await find(
      JOURNAL,
      { position_no: { $gt: after }, ...(traceId ? { trace_key: traceId } : {}) },
      options,
      {
        orderBy: [{ field: 'position_no', order: 'asc' }],
        limit: limit + 1,
      },
    );
    const events = rows.slice(0, limit).map((row) => {
      const e = JSON.parse(row.body);
      assert.ok(
        e.context.tenantId === tenant &&
          e.sequence === row.position_no &&
          e.eventId === row.name &&
          e.schemaVersion === 1,
        'INVALID_EVENT',
      );
      return e;
    });
    return { rows: events, next: rows.length > limit ? events.at(-1).sequence : null };
  }
  async function checkpoint(name) {
    assert.ok(valid(name), 'INVALID_CONSUMER');
    return (await one(CURSOR, { name }, options))?.position_no ?? 0;
  }
  async function acknowledge(tx, name, sequence) {
    const row = await one(CURSOR, { name }, tx);
    assert.equal((row?.position_no ?? 0) + 1, sequence, 'EVENT_GAP');
    if (row) await db.update(CURSOR, { id: row.id, position_no: sequence }, tx);
    else await db.insert(CURSOR, { name, position_no: sequence }, tx);
  }
  return { append, read, checkpoint, acknowledge };
}

// Never call application code inside the database queue. A subscriber may read
// the SDK, and a failed handler must not roll back an already committed write.
export function subscriptionHost(layer) {
  const active = new Map();
  let closing;
  async function deliver(name, handler, limit) {
    assert.equal(typeof handler, 'function', 'INVALID_HANDLER');
    const after = await layer.eventCheckpoint(name);
    const { rows, next } = await layer.readEvents({ after, limit });
    let position = after;
    for (const event of rows) {
      const { sequence } = event;
      const ack = await handler(event);
      assert.ok(ack === 'applied' || ack === 'duplicate', 'NOT_ACKNOWLEDGED');
      await layer.ackEvent(name, sequence);
      position = sequence;
    }
    return { count: rows.length, position, hasMore: next !== null };
  }
  return {
    events: Object.freeze({
      read: layer.readEvents,
      checkpoint: layer.eventCheckpoint,
      async consume(name, handler, limit = 50) {
        assert.ok(!closing, 'LAYER_CLOSED');
        assert.ok(!active.has(name), 'CONSUMER_BUSY');
        const running = deliver(name, handler, limit);
        active.set(name, running);
        try {
          return await running;
        } finally {
          active.delete(name);
        }
      },
    }),
    close() {
      if (!closing)
        closing = active.size
          ? Promise.allSettled([...active.values()]).then(() => layer.close())
          : layer.close();
      return closing;
    },
  };
}
