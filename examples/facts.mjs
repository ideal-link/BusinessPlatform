// Runs against temporary tenant databases. Questions are plain data and can
// change after recording. All results come through the normal service boundary.
import assert from 'node:assert/strict';
import { readFile, writeFile, rm, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDataLayer } from '../data/service.mjs';
import { identity, command, steps, at } from './payment-organization.mjs';
import { factOrganization, observations, observation } from './fact-organization.mjs';

export async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'gwy-standalone-'));
  const policy = factOrganization();
  let now = at('08:00');
  let app;
  async function close() {
    await app?.close();
    await rm(directory, { force: true, recursive: true });
  }
  try {
    app = await openDataLayer({
      directory,
      tenant: 'site',
      organization: policy,
      clock: () => new Date(now),
    });
    for (const [i, [post]] of observations.entries()) {
      now = at('08:' + String(i * 10).padStart(2, '0'));
      await app.recordFact(identity(post), observation(i));
    }
    for (const [i, step] of steps.entries()) {
      now = at(step[0]);
      await app.operate(identity(step[1]), command(step, i));
    }
    return { app, close, policy };
  } catch (error) {
    await close();
    throw error;
  }
}

async function validate() {
  const { app, close } = await fixture();
  const actor = identity('director');
  try {
    const plan = JSON.parse(await readFile(new URL('./questions.json', import.meta.url), 'utf8'));
    if (process.argv[2] === '--plan') {
      const question = JSON.parse(await readFile(process.argv[3], 'utf8'));
      console.log(JSON.stringify(await app.combine(actor, question), null, 2));
      return;
    }
    const initial = (await app.listOperations(actor)).rows;
    assert.equal(initial.length, 10);
    assert.equal(initial.filter((row) => row.number === null).length, 6);
    const groups = await app.combine(actor, plan);
    const [a, b] = groups.rows;
    assert.deepEqual(a, {
      $ownerDepartment: 'A',
      pieces: 20,
      minutes: 90,
      requested: 1000000,
      approved: 960000,
      paid: 960000,
      reduction: 40000,
      minutes_per_piece: 4.5,
      scenario: 864000,
    });
    assert.equal(b.pieces, 5);
    assert.equal(b.minutes, null);
    assert.equal(b.paid, null);
    const time = await app.combine(actor, {
      groupBy: ['activity'],
      sources: [
        {
          arrayId: 'work-A',
          grain: 'actions',
          measures: { minutes: { op: 'sum', field: 'duration' } },
        },
      ],
    });
    const picked = await app.combine(actor, {
      sources: plan.sources
        .slice(0, 2)
        .map((s, i) => ({
          ...s,
          where: [{ field: '$event', op: 'eq', value: ['obs-1', 'obs-5'][i] }],
        })),
      calculate: plan.calculate.filter((c) => c.as === 'minutes_per_piece'),
    });
    assert.deepEqual(picked.rows, [{ pieces: 12, minutes: 30, minutes_per_piece: 2.5 }]);
    const detail = await app.queryRows(actor, {
      arrayId: 'goods-A',
      grain: 'actions',
      select: ['material', 'quantity'],
      where: [{ field: 'quantity', op: 'gt', value: 10 }],
    });
    assert.equal(detail.rows.length, 1);
    const [trace] = (await app.listOperations(actor, { eventId: detail.rows[0].$event })).rows;
    assert.equal(trace.changes.quantity.after, 12);
    assert.equal(trace.operator.post.id, 'buyer');
    assert.equal(trace.number, null);
    await assert.rejects(
      app.queryRows(identity('buyer'), {
        arrayId: 'goods-A',
        grain: 'actions',
        select: ['note'],
      }),
      /UNIT_READ_FORBIDDEN/,
    );
    assert.deepEqual((await app.listOperations(actor)).rows, initial);
    const names = (await app.baseArrays(identity('buyer'))).map((a) => a.label);
    const report = [
      '# P0 补充验收 · 先留下事实，稍后再决定要问什么',
      '',
      '示例建设公司，同一天，使用虚构数据。运行 `npm run demo:facts` 可重新生成以下结果。',
      '',
      '## 哪些工作没有单据也可以记录？',
      '',
      '在第一笔付款之前，两个项目已经留下 6 次独立动作，均无单号、状态和事项版本。每次动作都有当时的任职、职责、岗位和系统时间。',
      '',
      '| 北京时间 | 归属部门 | 经办岗 | 动作 | 本次内容 |',
      '| --- | --- | --- | --- | --- |',
      ...initial.slice(0, 6).map((r) => {
        const v = r.changes;
        const content = v.quantity
          ? v.material.after + ' ' + v.quantity.after + ' 件'
          : v.duration
            ? v.activity.after + ' ' + v.duration.after + ' 分钟'
            : '仅见证，无数元变化';
        return (
          '| ' +
          [
            new Date(Date.parse(r.at) + 8 * 3600000).toISOString().slice(11, 16),
            r.address.departments.at(-1).name,
            r.operator.post.name,
            r.actionLabel,
            content,
          ].join(' | ') +
          ' |'
        );
      }),
      '',
      '同一岗位能查到的基础数组包括' + names.join('、') + '，仅限所选任职及对应组织路径。',
      '',
      '## 换一个问题，原始记录不用改',
      '',
      '随后四个岗位办理[原有材料款](payment.md)。管理员用[查询方案](../examples/questions.json)按归属部门分别汇总清点数量、投入时间和款项当前值。',
      '',
      '| 归属 | 清点件数 | 投入分钟 | 分钟/件 | 申请（元） | 核定（元） | 登记实付（元） |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...groups.rows.map(
        (r) =>
          '| ' +
          [
            r.$ownerDepartment === 'A' ? '甲项目' : '乙项目',
            r.pieces,
            r.minutes,
            r.minutes_per_piece,
            ...[r.requested, r.approved, r.paid].map((v) => (v === null ? null : v / 100)),
          ]
            .map((v) => v ?? '—')
            .join(' | ') +
          ' |',
      ),
      '',
      '- 甲项目清点两次、登记用时两次。两边分别合计后计算，见证不增加件数。乙项目没有登记用时或付款，空白不当作零。',
      '- 改按工作内容分组得到' +
        time.rows.map((r) => r.activity + ' ' + r.minutes + ' 分钟').join('、') +
        '。',
      '- 单独选 08:00 清点的 12 件和 08:40 登记的 30 分钟，试算为 ' +
        picked.rows[0].minutes_per_piece +
        ' 分钟/件。两条记录的原始内容和归属不变，这个选择也不建立批次关系。',
      '- 核减 ' +
        a.reduction / 100 +
        ' 元。若登记实付按九折模拟，结果为 ' +
        a.scenario / 100 +
        ' 元。实际登记仍为 ' +
        a.paid / 100 +
        ' 元。按项目并列展示不能证明某笔款对应某批材料。',
      '- 筛选单次清点超过 10 件，沿 ' +
        trace.eventId +
        ' 找到' +
        trace.operator.user.name +
        '在' +
        trace.operator.post.name +
        '清点的 ' +
        trace.changes.quantity.after +
        ' 件。该岗位可提交交接备注，但未获读取权，查询被拒绝。',
      '',
      '复查仍为 ' +
        initial.length +
        ' 次动作。6 次独立记录和 4 次款项办理通过同一入口可查，模拟和汇总没有增加原始记录。',
      '',
    ].join('\n');
    const file = fileURLToPath(new URL('../evidence/facts.md', import.meta.url));
    if (process.argv.includes('--write')) await writeFile(file, report);
    if (process.argv.includes('--check')) assert.equal(await readFile(file, 'utf8'), report);
    console.log(report);
  } finally {
    await close();
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await validate();
