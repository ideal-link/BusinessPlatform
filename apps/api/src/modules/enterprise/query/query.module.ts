import { QueryPort } from '../ports.ts'
import type { ReportInput } from '../ports.ts'
import { Injectable, Module } from '@nestjs/common'
import type { Source, Plan } from '@ideal-link/database'
import assert from 'node:assert/strict'
import type { PostContext } from '../../../access/access.module.ts'

@Injectable()
class QueryService implements QueryPort {
  async report({ log, client }: PostContext, input: ReportInput) {
    const { arrayId, where, offset = 0, measure, group } = input
    const entry = (await log.sdk('catalog', [], () => client.catalog())).find(
      (a) => a.id === arrayId,
    )
    assert(entry && Object.keys(entry.fields).length, 'ARRAY_FORBIDDEN')
    const base = entry.kind === 'base'
    const source: Source = { arrayId, grain: base || entry.matter ? 'current' : 'actions', where }
    const detail = {
      ...source,
      select: base
        ? Object.keys(entry.fields)
        : entry.matter
          ? ['$number', '$lastAt', '$state', '$definitionVersion', ...Object.keys(entry.fields)]
          : ['$at', '$user', '$operatorPost', '$definitionVersion', ...Object.keys(entry.fields)],
      limit: 15,
      offset,
    }
    const plan: Plan = {
      sources: [
        {
          ...source,
          measures: {
            records: { op: 'count' },
            ...(measure ? { total: { op: 'sum', field: measure } } : {}),
          },
        },
      ],
      groupBy: group ? [group] : [],
      limit: 100,
    }
    if (input.withPosts) {
      assert(!base && measure, 'INVALID_MEASURE')
      plan.groupBy = ['$ownerDepartment']
      plan.sources.push({
        arrayId: 'base:appointment',
        grain: 'current',
        measures: { appointments: { op: 'count' } },
      })
      plan.calculate = [{ as: 'per_post', op: 'div', left: 'total', right: 'appointments' }]
    }
    const rows = await log.sdk('queryRows', detail, () => client.queryRows(detail))
    const totals = await log.sdk('combine', plan, () => client.combine(plan))
    return { rows, totals }
  }
}
@Module({ providers: [{ provide: QueryPort, useClass: QueryService }], exports: [QueryPort] })
export class QueryModule {}
