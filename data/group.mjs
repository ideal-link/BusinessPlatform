import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { identifier, instant } from './organization.mjs';
import { plain } from './units.mjs';

// Shared group directory. Its file contains approvals only, never tenant business rows.
export function openGroupRegistry({ file, companies, clock = () => new Date() }) {
  const directory = new Map(),
    tenants = new Set();
  for (const entry of structuredClone(companies)) {
    const { id, group, tenant, offers = {} } = entry;
    assert.ok(
      !directory.has(identifier(id)) && !tenants.has(identifier(tenant)),
      'DUPLICATE_COMPANY',
    );
    if (group !== undefined) identifier(group);
    assert.ok(plain(offers), 'INVALID_OFFERS');
    for (const tags of Object.values(offers))
      assert.ok(
        Array.isArray(tags) && tags.includes('name') && tags.every((t) => typeof t === 'string'),
        'INVALID_OFFERS',
      );
    directory.set(id, { tenant, group, offers });
    tenants.add(tenant);
  }
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS loans (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, borrower TEXT NOT NULL, object TEXT NOT NULL,
    fields TEXT NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL,
    applicant TEXT NOT NULL, reviewer TEXT, revoked_by TEXT
  );
  CREATE INDEX IF NOT EXISTS ix_loans ON loans(borrower,owner,object,status,expires);`);
  function verify(tenant, company) {
    assert.equal(directory.get(company)?.tenant, tenant, 'COMPANY_MISMATCH');
  }
  function checkSource(borrower, owner, object) {
    const source = directory.get(owner),
      target = directory.get(borrower);
    assert.ok(
      source?.group && source.group === target?.group && borrower !== owner,
      'SAME_GROUP_REQUIRED',
    );
    assert.ok(
      Object.hasOwn(source.offers, object) && !Object.hasOwn(target.offers, object),
      'NOT_LENDABLE',
    );
    return source.offers[object];
  }
  function tags(borrower, owner, object) {
    const offered = checkSource(borrower, owner, object);
    const loan = db
      .prepare(
        "SELECT fields FROM loans WHERE borrower=? AND owner=? AND object=? AND status='approved' AND expires>?",
      )
      .get(borrower, owner, object, clock().getTime());
    return loan && JSON.parse(loan.fields).filter((k) => offered.includes(k));
  }
  function act(session, action, input) {
    const { identity, powers } = session;
    const self = identity.company.id,
      stamp = JSON.stringify({ identity, at: clock().toISOString() });
    assert.ok(['apply', 'approve', 'reject', 'revoke'].includes(action), 'UNKNOWN_DECISION');
    assert.ok(powers.has(action === 'apply' ? 'borrow.apply' : 'borrow.approve'), 'FORBIDDEN');
    if (action === 'apply') {
      const { owner, object, fields, until } = input;
      const offered = checkSource(self, owner, object),
        expires = instant(until);
      assert.ok(
        expires > clock().getTime() &&
          Array.isArray(fields) &&
          fields.includes('name') &&
          fields.every((k) => offered.includes(k)),
        'INVALID_LOAN',
      );
      const id = randomUUID();
      db.prepare(
        "INSERT INTO loans(id,owner,borrower,object,fields,expires,status,applicant) VALUES(?,?,?,?,?,?,'pending',?)",
      ).run(id, owner, self, object, JSON.stringify(fields), expires, stamp);
      return id;
    }
    const loan = db.prepare('SELECT * FROM loans WHERE id=? AND owner=?').get(input.id, self);
    assert.ok(loan, 'UNKNOWN_LOAN');
    checkSource(loan.borrower, self, loan.object);
    if (action === 'revoke') {
      const result = db
        .prepare("UPDATE loans SET status='revoked',revoked_by=? WHERE id=? AND status='approved'")
        .run(stamp, loan.id);
      assert.equal(result.changes, 1, 'INACTIVE_LOAN');
      return;
    }
    assert.ok(loan.status === 'pending' && loan.expires > clock().getTime(), 'INACTIVE_LOAN');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (action === 'approve')
        db.prepare(
          "UPDATE loans SET status='superseded' WHERE borrower=? AND owner=? AND object=? AND status='approved'",
        ).run(loan.borrower, self, loan.object);
      const result = db
        .prepare("UPDATE loans SET status=?,reviewer=? WHERE id=? AND status='pending'")
        .run(action === 'approve' ? 'approved' : 'rejected', stamp, loan.id);
      assert.equal(result.changes, 1, 'INACTIVE_LOAN');
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  function list({ identity, powers }) {
    const id = identity.company.id;
    return db
      .prepare(
        'SELECT id,owner,borrower,object,fields,expires,status FROM loans WHERE borrower=? OR owner=?',
      )
      .all(powers.has('borrow.apply') ? id : null, powers.has('borrow.approve') ? id : null)
      .map((row) => ({
        ...row,
        fields: JSON.parse(row.fields),
        status:
          ['pending', 'approved'].includes(row.status) && row.expires <= clock().getTime()
            ? 'expired'
            : row.status,
      }));
  }
  return {
    verify,
    groupOf: (id) => directory.get(id)?.group,
    checkSource,
    tags,
    act,
    list,
    close: () => db.close(),
  };
}
