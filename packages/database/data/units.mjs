import assert from 'node:assert/strict';

export function minutes(value, unit) {
  const factor = unit === 'h' ? 60 : unit === 'min' ? 1 : 0;
  assert.ok(
    typeof value === 'number' && Number.isFinite(value) && value > 0 && factor > 0,
    'INVALID_UNIT',
  );
  const raw = value * factor;
  assert.ok(
    Math.abs(raw - Math.round(raw)) < 1e-8 &&
      Number.isSafeInteger(Math.round(raw)) &&
      Math.round(raw) > 0,
    'INVALID_DURATION',
  );
  return Math.round(raw);
}

export function plain(value) {
  return (
    value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
  );
}

export function normalize(field, value) {
  if (field.type === 'text') {
    assert.ok(
      typeof value === 'string' && value.trim().length > 0 && [...value].length <= field.max,
      'INVALID_TEXT',
    );
    return value.trim();
  }
  if (field.type === 'integer') {
    assert.ok(
      Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000,
      'INVALID_QUANTITY',
    );
    return value;
  }
  if (field.type === 'day') {
    assert.ok(
      typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value,
      'INVALID_DAY',
    );
    return value;
  }
  if (field.type === 'minutes') {
    assert.ok(
      plain(value) &&
        Object.keys(value).length === 2 &&
        Object.hasOwn(value, 'amount') &&
        Object.hasOwn(value, 'unit'),
      'INVALID_DURATION',
    );
    const n = minutes(value.amount, value.unit);
    assert.ok(n <= 1440, 'INVALID_DURATION');
    return n;
  }
  throw Error('UNIT_NOT_WRITABLE');
}
