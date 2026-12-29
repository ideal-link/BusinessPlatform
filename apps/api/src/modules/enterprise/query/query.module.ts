import { QueryPort } from '../ports.ts'
import type { Report } from '@ideal-link/contracts/enterprise'
import type { ReportInput } from '../ports.ts'
import { Injectable, Module } from '@nestjs/common'
import type { Source, Plan } from '@ideal-link/database'
import assert from 'node:assert/strict'
import type { PostContext } from '../../../access/access.module.ts'

@Injectable()
class QueryService implements QueryPort {
  async report({ log, client }: PostContext, input: ReportInput) {
    const { arrayId, where, offset = 0, measure, group } = input
    const catalog = await log.sdk('catalog', [], () => client.catalog())
    const entry = catalog.find((a) => a.id === arrayId)
    assert(entry && Object.keys(entry.fields).length, 'ARRAY_FORBIDDEN')
    assert(input.historyOffset === undefined || input.historyId, 'INVALID_HISTORY_QUERY')
    assert(!input.historyId || (entry.report && input.details), 'DETAIL_FORBIDDEN')
    if (entry.report) {
      assert(!input.withPosts && !measure, 'INVALID_MEASURE')
      const ids = [arrayId, ...(input.include ?? [])]
      assert(new Set(ids).size === ids.length, 'INVALID_ARRAY_SELECTION')
      const plan: Plan = {
        sources: [],
        groupBy:
          group === '$departmentPost' ? ['$ownerDepartment', '$ownerPost'] : group ? [group] : [],
        calculate: [],
        limit: 50,
        offset: input.page ?? 0,
      }
      for (const [i, id] of ids.entries()) {
        const item = catalog.find((a) => a.id === id)
        assert(item?.report && item.report.key === entry.report.key, 'ARRAY_FORBIDDEN')
        const n = 'count_' + i
        const source: Plan['sources'][number] = {
          arrayId: id,
          grain: 'current',
          where,
          measures: { [n]: { op: 'count' } },
        }
        for (const [j, field] of item.report.indicators.entries()) {
          const suffix = i + '_' + j
          const yes = 'yes_' + suffix
          source.measures[yes] = { op: 'sum', field }
          plan.calculate!.push(
            { op: 'sub', left: n, right: yes, as: 'no_' + suffix },
            { op: 'div', left: yes, right: n, as: 'rate_' + suffix },
          )
        }
        plan.sources.push(source)
      }
      // Summary-only roles never issue a detail query, even to populate a hidden tab.
      const rows: Report['rows'] = input.details
        ? await client.queryRows({
            arrayId,
            grain: 'current',
            where,
            select: [
              '$at',
              '$ownerDepartment',
              '$ownerPost',
              '$departmentName',
              '$postName',
              '$policy',
              '$origin',
              ...Object.keys(entry.fields),
            ],
            limit: 15,
            offset,
          })
        : { rows: [], next: null }
      // Only drill into a row returned by the same authorized, filtered page.
      let history: Report['history']
      if (input.historyId) {
        assert(
          rows.rows.some((r) => r.$event === input.historyId),
          'RECORD_NOT_FOUND',
        )
        history = await client.moduleHistory({
          arrayId,
          recordId: input.historyId,
          offset: input.historyOffset,
          limit: 10,
        })
      }
      const totals = await log.sdk('combine', plan, () => client.combine(plan))
      return history ? { rows, totals, history } : { rows, totals }
    }
    assert(!input.include && !input.details && !input.page, 'INVALID_ARRAY_SELECTION')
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
