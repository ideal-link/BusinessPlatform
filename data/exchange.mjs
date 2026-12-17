import assert from 'node:assert/strict';
import { sign, verify } from 'node:crypto';
import { RECEIPT, SHIPPING, TRANSFER } from './catalog.mjs';
import { identifier, producer } from './organization.mjs';
import { normalize, plain } from './units.mjs';

const contract = 'shipping.receipt.v1';
const exact = (obj, keys) =>
  assert.ok(
    plain(obj) &&
      Object.keys(obj).length === keys.length &&
      keys.every((k) => Object.hasOwn(obj, k)),
    'INVALID_PACKET',
  );
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const ackName = contract + '.ack';
const descending = { orderBy: [{ field: 'sequence_no', order: 'desc' }] };

// Only keys from the trusted partner directory are used. No peer has a handle to
// the other company's database. A transport may retry either signed envelope.
export function createExchange({
  db,
  company,
  partners,
  one,
  revision,
  options,
  transaction,
  queued,
  authorize,
  allowRecord,
  recordRevision,
  digest,
  models,
}) {
  const { privateKey, peers } = partners;
  const bytes = (body) => Buffer.from(digest(body), 'hex');
  function seal(body) {
    assert.ok(
      privateKey?.type === 'private' && privateKey.asymmetricKeyType === 'ed25519',
      'INVALID_SIGNING_KEY',
    );
    return { body, signature: sign(null, bytes(body), privateKey).toString('base64') };
  }
  function partner(id, permission) {
    identifier(id);
    assert.ok(
      id !== company && Object.hasOwn(peers, id) && peers[id][permission] === true,
      'PARTNER_FORBIDDEN',
    );
    return peers[id].publicKey;
  }
  function open(packet, kind, permission) {
    exact(packet, ['body', 'signature']);
    const { body, signature } = packet;
    assert.ok(
      plain(body) && body.to === company && body.contract === kind && typeof signature === 'string',
      'INVALID_ROUTE',
    );
    const key = partner(body.from, permission);
    assert.ok(
      key?.type === 'public' &&
        key.asymmetricKeyType === 'ed25519' &&
        verify(null, bytes(body), key, Buffer.from(signature, 'base64')),
      'INVALID_SIGNATURE',
    );
    return body;
  }
  function streamOf({ from, to, source }) {
    return digest({ contract, from, to, source });
  }
  function permission(actor, sending) {
    const access = sending
      ? authorize(actor, 'shipping.create', 'send')
      : authorize(actor, 'receipt.review', 'receive');
    const exposed = sending
      ? ['number', 'product', 'pieces']
      : ['number', 'material', 'quantity', 'shippingNo', 'supplier', 'status'];
    assert.ok(
      exposed.every((k) => Object.hasOwn(access.form.head, k)),
      'MISSING_EXCHANGE_FIELDS',
    );
    return access;
  }
  async function send(actor, input) {
    const access = permission(actor, true);
    exact(input, ['id', 'expectedVersion', 'to', 'action']);
    const { id, expectedVersion, to, action } = input;
    assert.ok(
      typeof id === 'string' &&
        id &&
        positive(expectedVersion) &&
        ['issue', 'correct', 'cancel'].includes(action),
      'INVALID_SEND',
    );
    partner(to, 'send');
    return transaction(async (tx) => {
      const head = await one(SHIPPING, { id }, tx);
      allowRecord(access, head);
      const source = digest({ company, id }),
        route = { contract, from: company, to, source };
      const stream = streamOf(route);
      const last = await one(TRANSFER, { direction: 'out', stream }, tx, descending);
      const prior = last && JSON.parse(last.packet);
      if (prior?.body.action === action && prior.body.version === expectedVersion) return prior;
      assert.equal(
        (await revision(SHIPPING, id, tx))?.row_version,
        expectedVersion,
        'STALE_RECORD',
      );
      if (last) {
        assert.ok(last.ack, 'AWAITING_ACK');
        const result = JSON.parse(last.ack).body;
        assert.ok(result.outcome !== 'cancelled', 'ALREADY_CANCELLED');
        assert.ok(
          (action === 'correct' && expectedVersion > prior.body.version) ||
            (action === 'cancel' && result.localNumber !== null),
          'INVALID_TRANSITION',
        );
      } else assert.equal(action, 'issue', 'ISSUE_REQUIRED');
      // The contract is an explicit allowlist. Even the sender's internal memo is excluded.
      const body = {
        ...route,
        sequence: (last?.sequence_no ?? 0) + 1,
        version: expectedVersion,
        action,
        fields: { number: head.name, product: head.goods, pieces: head.pieces },
      };
      const packet = seal(body);
      await db.insert(
        TRANSFER,
        {
          name: digest(body),
          direction: 'out',
          stream,
          sequence_no: body.sequence,
          packet: JSON.stringify(packet),
          local_id: id,
          operator: JSON.stringify(access.identity),
        },
        tx,
      );
      return packet;
    });
  }
  function mapped(body) {
    exact(body, ['contract', 'from', 'to', 'source', 'sequence', 'version', 'action', 'fields']);
    assert.ok(
      typeof body.source === 'string' &&
        /^[0-9a-f]{64}$/.test(body.source) &&
        positive(body.version) &&
        positive(body.sequence),
      'INVALID_PACKET',
    );
    exact(body.fields, ['number', 'product', 'pieces']);
    const target = models[RECEIPT].fields;
    return {
      supplier: body.from,
      external_no: normalize(target.external_no, body.fields.number),
      material: normalize(target.material, body.fields.product),
      quantity: normalize(target.quantity, body.fields.pieces),
    };
  }
  async function receive(actor, packet, decision) {
    const access = permission(actor, false);
    const body = open(packet, contract, 'receive');
    assert.ok(['accept', 'reject'].includes(decision), 'INVALID_DECISION');
    const data = mapped(body),
      name = digest(body),
      stream = streamOf(body);
    return transaction(async (tx) => {
      const prior = await one(TRANSFER, { name, direction: 'in' }, tx);
      if (prior) {
        if (prior.local_id) allowRecord(access, await one(RECEIPT, { id: prior.local_id }, tx));
        else assert.equal(JSON.parse(prior.operator).post.id, access.identity.post.id, 'FORBIDDEN');
        return JSON.parse(prior.ack);
      }
      const last = await one(TRANSFER, { direction: 'in', stream }, tx, descending);
      assert.equal(body.sequence, (last?.sequence_no ?? 0) + 1, 'OUT_OF_ORDER');
      const previous = last && JSON.parse(last.packet).body;
      let row = last?.local_id ? await one(RECEIPT, { id: last.local_id }, tx) : undefined;
      if (row) {
        allowRecord(access, row);
        assert.notEqual(row.state, 'cancelled', 'ALREADY_CANCELLED');
        assert.equal(data.external_no, row.external_no, 'NUMBER_MISMATCH');
      }
      if (!previous) assert.equal(body.action, 'issue', 'ISSUE_REQUIRED');
      else
        assert.ok(
          (body.action === 'correct' && body.version > previous.version) ||
            (body.action === 'cancel' && row && body.version >= previous.version),
          'INVALID_TRANSITION',
        );
      let outcome = 'rejected';
      if (decision === 'accept') {
        outcome = body.action === 'cancel' ? 'cancelled' : 'accepted';
        let version = 1;
        if (row) {
          version = (await revision(RECEIPT, row.id, tx)).row_version + 1;
          const changes =
            outcome === 'cancelled' ? { state: outcome } : { ...data, state: outcome };
          await db.update(RECEIPT, { id: row.id, ...changes }, tx);
          row = await one(RECEIPT, { id: row.id }, tx);
        } else {
          row = await db.insert(
            RECEIPT,
            {
              name: 'RC-' + stream.slice(0, 32),
              ...data,
              state: outcome,
              ...producer(access.identity),
            },
            tx,
          );
        }
        allowRecord(access, row);
        await recordRevision(access, row, version, 'rx.' + name.slice(0, 40), name, tx, {
          contract,
          company: body.from,
          source: body.source,
          sequence: body.sequence,
          version: body.version,
          participants: [body.from, company],
        });
      }
      const ack = seal({
        contract: ackName,
        from: company,
        to: body.from,
        ref: name,
        outcome,
        localNumber: row?.name ?? null,
      });
      await db.insert(
        TRANSFER,
        {
          name,
          direction: 'in',
          stream,
          sequence_no: body.sequence,
          packet: JSON.stringify(packet),
          ack: JSON.stringify(ack),
          operator: JSON.stringify(access.identity),
          ...(row ? { local_id: row.id } : {}),
        },
        tx,
      );
      return ack;
    });
  }
  async function acknowledge(ack) {
    const body = open(ack, ackName, 'send');
    exact(body, ['contract', 'from', 'to', 'ref', 'outcome', 'localNumber']);
    assert.ok(typeof body.ref === 'string' && /^[0-9a-f]{64}$/.test(body.ref), 'INVALID_ACK');
    return transaction(async (tx) => {
      const sent = await one(TRANSFER, { name: body.ref, direction: 'out' }, tx);
      assert.ok(sent, 'UNKNOWN_TRANSFER');
      const original = JSON.parse(sent.packet).body;
      assert.ok(
        original.to === body.from &&
          ['rejected', original.action === 'cancel' ? 'cancelled' : 'accepted'].includes(
            body.outcome,
          ),
        'INVALID_ACK',
      );
      assert.ok(
        body.localNumber === 'RC-' + sent.stream.slice(0, 32) ||
          (body.localNumber === null && body.outcome === 'rejected'),
        'INVALID_ACK',
      );
      if (sent.ack)
        assert.equal(digest(JSON.parse(sent.ack).body), digest(body), 'CONFLICTING_ACK');
      else await db.update(TRANSFER, { id: sent.id, ack: JSON.stringify(ack) }, tx);
      return body.outcome;
    });
  }
  async function status(actor, id, to) {
    const access = permission(actor, true);
    assert.ok(typeof id === 'string' && id, 'INVALID_SEND');
    partner(to, 'send');
    allowRecord(access, await one(SHIPPING, { id }, options));
    const stream = streamOf({ from: company, to, source: digest({ company, id }) });
    const last = await one(TRANSFER, { direction: 'out', stream }, options, descending);
    if (!last) return null;
    return {
      sequence: last.sequence_no,
      packet: JSON.parse(last.packet),
      ack: last.ack ? JSON.parse(last.ack) : null,
    };
  }
  return {
    send: queued(send),
    receive: queued(receive),
    acknowledge: queued(acknowledge),
    transferStatus: queued(status),
  };
}
