// Generates a human-readable acceptance record using only the public data service.
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDataLayer } from '../data/service.mjs';
import { identity, paymentOrganization, steps, command, at } from './payment-organization.mjs';

const directory = await mkdtemp(join(tmpdir(), 'payment-demo-'));
const policy = paymentOrganization(),
  viewer = identity('director');
let now = at('09:00');
const app = await openDataLayer({
  directory,
  tenant: 'site',
  organization: policy,
  clock: () => new Date(now),
});
const money = (cents) =>
  cents === null
    ? '未产生'
    : (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const time = (timestamp) =>
  new Date(timestamp).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
const path = (address) =>
  [address.company, ...address.departments, address.post].map((x) => x.name).join(' → ');
async function validate() {
  const [item] = (await app.arrayDirectory(viewer)).filter(
    (r) => r.address.array.name === '甲项目材料款',
  );
  const arrayId = item.address.array.id;
  const stages = [];
  for (const [i, step] of steps.entries()) {
    now = at(step[0]);
    const actor = identity(step[1]);
    const [entry] = (await app.arrayDirectory(actor)).filter((r) => r.address.array.id === arrayId);
    const cmd = command(step, i);
    const saved = await app.operate(actor, cmd);
    const totals = await app.paymentTotals(viewer, arrayId);
    stages.push({ saved, totals, label: entry.actions[step[2]].label });
  }
  assert.deepEqual(
    stages.map((s) => s.totals.paid_cents),
    [0, 0, 0, 960000],
  );
  const number = stages[0].saved.number;
  const read = await app.getMatter(viewer, arrayId, number);
  const approved = await app.getMatter(viewer, arrayId, number, 2);
  assert.equal(approved.values.paid_cents, null);
  await app.operate(identity('cashier'), command(steps[3], 3));
  await assert.rejects(app.getMatter(identity('west'), arrayId, number), /ARRAY_FORBIDDEN/);

  // Transfer the project to a different parent and replace its operator.
  const next = structuredClone(policy);
  next.version++;
  const dept = next.departments.find((d) => d.id === 'A');
  dept.parent = 'hq';
  dept.name = '甲工程中心';
  now = at('15:00');
  next.appointments.find((a) => a.post === 'buyer').until = now;
  next.appointments.push({ post: 'buyer', user: 'chen', from: now });
  await app.publishOrganization(next);
  const successor = { ...identity('buyer'), userId: 'chen' };
  await assert.rejects(app.listOperations(identity('buyer')), /INACTIVE_POST/);
  const [old] = await app.arrayDirectory(successor, 1);
  const [latest] = await app.arrayDirectory(successor);
  const query = {
    company: old.address.company.id,
    ownerPath: old.address.departments.map((d) => d.id),
    ownerPost: old.address.post.id,
    number,
    from: at('09:00'),
    until: at('15:00'),
  };
  const { rows } = await app.listOperations(viewer, query);
  assert.equal(rows.length, 4);
  assert.deepEqual(
    rows.map((r) => r.actionLabel),
    stages.map((s) => s.label),
  );
  const finance = await app.listOperations(viewer, {
    ...query,
    operatorDepartment: 'finance-dept',
  });
  assert.deepEqual(
    finance.rows.map((e) => e.action),
    ['review', 'pay'],
  );
  const payments = await app.listOperations(viewer, {
    ...query,
    user: 'zhou',
    operatorPost: 'cashier',
    action: 'pay',
    from: at('13:00'),
  });
  assert.equal(payments.rows.length, 1);
  const inherited = await app.listOperations(successor, query);
  assert.equal(inherited.rows.length, 4);
  assert.equal(inherited.rows.at(-1).changes.proof, undefined);
  const sums = await app.paymentTotals(viewer, arrayId);
  assert.deepEqual(sums, {
    currency: 'CNY',
    count: 1,
    requested_cents: 1000000,
    approved_cents: 960000,
    paid_cents: 960000,
  });

  function changes(row) {
    return (
      Object.entries(row.changes)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, { after }]) => {
          const field = item.fields[key];
          const value =
            field.unit === '分' ? money(after) + ' 元' : key === 'paid_at' ? time(after) : after;
          return field.label + ' ' + value;
        })
        .join('，') || '只记录复核动作'
    );
  }
  const output = [
    '# 一笔材料款怎样产生和取回',
    '',
    '2026 年 12 月 16 日（模拟，北京时间） · [运行示例](../examples/payment.mjs) · [设计与接口](../docs/operations.md)',
    '',
    '**' +
      number +
      '**　' +
      read.values.payer +
      ' 向 ' +
      read.values.payee +
      ' 支付' +
      read.values.purpose +
      '。金额单位为人民币元。本例只登记模拟支付结果，无银行交易。',
    '',
    '原归属为 ' + path(read.address) + '，职责为“' + read.address.duty.name + '”。',
    '',
    '## 业务办理',
    '',
    '| 时间 | 操作部门与岗位 | 经办人 | 动作 | 当次新增数元 | 累计实付 |',
    '| --- | --- | --- | --- | --- | ---: |',
    ...rows.map(
      (row, i) =>
        '| ' +
        [
          time(row.at),
          row.operator.departments.at(-1).name + ' · ' + row.operator.post.name,
          row.operator.user.name,
          row.actionLabel,
          changes(row),
          money(stages[i].totals.paid_cents),
        ].join(' | ') +
        ' |',
    ),
    '',
    '**核定时回查**　申请 ' +
      money(approved.values.requested_cents) +
      ' 元，核定 ' +
      money(approved.values.approved_cents) +
      ' 元，实付金额' +
      money(approved.values.paid_cents) +
      '。',
    '',
    '**最终汇总**　' +
      sums.count +
      ' 笔事项，' +
      rows.length +
      ' 次动作，' +
      rows.reduce((n, r) => n + Object.keys(r.changes).length, 0) +
      ' 项数元变化。申请 ' +
      money(sums.requested_cents) +
      ' 元，核减 ' +
      money(sums.requested_cents - sums.approved_cents) +
      ' 元，实付 ' +
      money(sums.paid_cents) +
      ' 元。重复提交同一支付请求未增加笔数或金额。',
    '',
    '## 管理者如何取数',
    '',
    '| 查询条件 | 结果 |',
    '| --- | --- |',
    '| 沿原项目和责任岗，查 09:00 至 15:00 的这笔款项 | ' +
      rows.length +
      ' 次动作，包含财务部代办 |',
    '| 在此事项内只看财务部经办 | ' + finance.rows.length + ' 次，财务复核和登记实付 |',
    '| 13:00 后，由周出纳经办的实付登记 | ' +
      payments.rows.length +
      ' 次，凭证号 ' +
      payments.rows[0].changes.proof.after +
      ' |',
    '| 乙项目材料员查甲项目 | 无权查看 |',
    '',
    '## 组织调整后沿原地址查找',
    '',
    '- 调整前为 ' + path(old.address) + '。',
    '- 调整后为 ' + path(latest.address) + '。',
    '- 接任人 ' +
      app.directory(successor).user.name +
      ' 仍能查回 ' +
      inherited.rows.length +
      ' 次动作，首笔申请人保留为 ' +
      inherited.rows[0].operator.user.name +
      '。接任人无权查看支付凭证号，原任职已失效。',
    '',
  ];
  return output.join('\n');
}
try {
  const report = await validate();
  const target = new URL('../evidence/payment.md', import.meta.url);
  if (process.argv.includes('--write')) await writeFile(target, report);
  if (process.argv.includes('--check')) assert.equal(await readFile(target, 'utf8'), report);
  console.log(report);
} finally {
  await app.close();
  await rm(directory, { recursive: true, force: true });
}
