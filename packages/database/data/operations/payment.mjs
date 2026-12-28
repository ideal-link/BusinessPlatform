// The platform supplies a typed array and its admissible actions. No UI or form is required.
import { checkValues } from './workflow.mjs';
import assert from 'node:assert/strict';
import { normalize, plain } from '../units.mjs';

const amount = (label) => ({ type: 'integer', label, unit: '分', required: false });
const text = (label, max = 80) => ({ type: 'text', label, max });
export const payment = {
  key: 'payment',
  object: 'gwy_payment',
  label: '款项',
  version: 1,
  fields: {
    payer: text('付款方'),
    payee: text('收款方'),
    purpose: text('用途', 150),
    currency: { ...text('币种', 3), allowed: ['CNY'] },
    requested_cents: { ...amount('申请金额'), required: true },
    approved_cents: amount('核定金额'),
    paid_cents: amount('实付金额'),
    paid_at: { ...text('打款时间', 24), required: false },
    proof: { ...text('支付凭证号'), required: false },
    rejection: { ...text('退回原因', 150), required: false },
  },
  actions: {
    apply: {
      label: '发起',
      from: null,
      to: 'requested',
      write: ['payer', 'payee', 'purpose', 'currency', 'requested_cents'],
    },
    amend: {
      label: '补正申请',
      from: 'requested',
      to: 'requested',
      write: ['purpose', 'requested_cents'],
      partial: true,
    },
    approve: {
      label: '核定',
      from: 'requested',
      to: 'approved',
      write: ['approved_cents'],
      needs: ['requested_cents', 'currency'],
    },
    reject: { label: '驳回', from: 'requested', to: 'rejected', write: ['rejection'] },
    review: {
      label: '财务复核',
      from: 'approved',
      to: 'reviewed',
      write: [],
      needs: ['payer', 'payee', 'approved_cents', 'currency'],
    },
    pay: {
      label: '登记实付',
      from: 'reviewed',
      to: 'paid',
      write: ['paid_cents', 'paid_at', 'proof'],
      needs: ['payer', 'payee', 'approved_cents', 'currency'],
    },
  },
};

// Separate from the immutable V1 publication, so existing snapshots remain identical.
const paymentChecks = {
  approve: [
    { left: 'approved_cents', op: 'lte', right: 'requested_cents', error: 'OVER_REQUESTED' },
  ],
  pay: [{ left: 'paid_cents', op: 'eq', right: 'approved_cents', error: 'PAYMENT_MISMATCH' }],
};

export function paymentChanges(current, action, values, now) {
  const rule = payment.actions[action];
  assert.ok(
    plain(values) && Object.keys(values).every((k) => rule.write.includes(k)),
    'INVALID_UNITS',
  );
  const update = {};
  for (const field of rule.write) {
    if (rule.partial && !Object.hasOwn(values, field)) continue;
    assert.ok(Object.hasOwn(values, field), 'MISSING_UNIT');
    const unit = payment.fields[field],
      value = values[field];
    if (unit.unit === '分') {
      assert.ok(
        Number.isSafeInteger(value) && value > 0 && value <= 999_999_999_999,
        'INVALID_CENTS',
      );
      update[field] = value;
    } else {
      update[field] = normalize(unit, value);
      if (unit.allowed) assert.ok(unit.allowed.includes(update[field]), 'INVALID_CURRENCY');
    }
  }
  checkValues(paymentChecks[action], current, update);
  if (action === 'pay') {
    const at = Date.parse(update.paid_at);
    assert.ok(
      Number.isFinite(at) &&
        new Date(at).toISOString() === update.paid_at &&
        update.paid_at >= current.last_at &&
        update.paid_at <= now,
      'INVALID_PAYMENT_TIME',
    );
  }
  const changed = Object.fromEntries(Object.entries(update).filter(([k, v]) => v !== current?.[k]));
  if (rule.partial) assert.ok(Object.keys(changed).length, 'NO_CHANGE');
  return changed;
}
