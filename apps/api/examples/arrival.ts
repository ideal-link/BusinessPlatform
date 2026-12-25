// Run from the repository root with pnpm run example:sdk. The web demo stays untouched.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '@ideal-link/database'
import { initial } from '../src/seed.ts'

const directory = await mkdtemp(join(tmpdir(), 'arrival-'))
try {
  const db = await openDatabase({ directory, tenant: 'demo', organization: initial() })
  try {
    // 实际服务从登录会话和已选岗位取得这两个标识。
    const buyer = db.forActor({ userId: 'lin', postId: 'buyer' })
    const manager = db.forActor({ userId: 'wang', postId: 'manager' })
    const entry = (await buyer.arrayDirectory()).find((a) => a.address.array.id === 'arr_arrival')
    assert(entry?.actions.submit)
    const { id: arrayId, version: definitionVersion } = entry.address.array
    console.log(
      '材料员可填写',
      Object.values(entry.writeFields).map((f) => f.label),
    )

    // 业务提交一次生成一个 requestId。超时重试要复用相同编号和内容。
    const command = {
      arrayId,
      definitionVersion,
      action: 'submit',
      requestId: 'arrival_001',
      values: { material: '钢管', quantity: 27, note: '送货单已交接' },
    }
    const receipt = await buyer.recordFact(command)
    assert.deepEqual(await buyer.recordFact(command), receipt)

    const source = { arrayId, grain: 'actions' as const }
    const detail = await manager.queryRows({
      ...source,
      select: ['$user', 'material', 'quantity', 'note'],
    })
    const summary = await manager.combine({
      sources: [{ ...source, measures: { pieces: { op: 'sum', field: 'quantity' } } }],
      groupBy: ['material'],
    })
    assert.equal(summary.rows[0].pieces, 27)
    console.table(detail.rows)
    console.table(summary.rows)

    // 备注对材料员只写。项目经理可以读取原始动作中的备注。
    const query = { arrayId, eventId: receipt.eventId }
    const mine = (await buyer.listOperations(query)).rows[0]
    const original = (await manager.listOperations(query)).rows[0]
    assert.equal(mine.changes.note, undefined)
    assert.equal(original.changes.note.after, command.values.note)
    console.log(
      '经办人',
      original.operator.user.name,
      '责任岗',
      original.address.post.name,
      '登记时间',
      original.at,
    )
  } finally {
    await db.close()
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}
