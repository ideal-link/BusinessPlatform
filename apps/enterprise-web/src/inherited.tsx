import { useState } from 'react'
import {
  ResourcePanel,
  DefinitionForm,
  actionNames,
  toggle,
  type ResourceEditorProps,
} from '@ideal-link/array-designer'
import { useApp } from './shared.tsx'
import type { ResourceCatalog } from '@ideal-link/contracts/shared'

export function Inherited() {
  const { api, jump } = useApp()
  return (
    <ResourcePanel
      scope="enterprise"
      title="继承数组"
      description="采用公务侯授权的数组，指定经办和查阅岗位。"
      selected={jump.array?.replace(/^res_/, '')}
      loadCatalog={() => api<ResourceCatalog>('enterpriseCatalog')}
      change={(cmd) => api('enterpriseChange', cmd)}
      published="已发布到岗位，当前组织权限已生效"
      empty={
        <>
          <p>请在公务侯后台发布数组并授权，返回后刷新。</p>
          <a href="/product/">前往上级后台 →</a>
        </>
      }
      describeItem={(item) => (item.own ? 'V' + item.own.version + ' · 已启用' : '待采用')}
    >
      {(props) => <AssignmentForm {...props} />}
    </ResourcePanel>
  )
}
const defaults: Record<string, string> = {
  apply: 'buyer',
  approve: 'manager',
  review: 'finance',
  pay: 'cashier',
  submit: 'buyer',
}

function AssignmentForm(props: ResourceEditorProps) {
  const { catalog, item, save } = props
  const { posts = [], departments = [] } = catalog
  const { own } = item
  const workflow = item.source?.workflow ?? own?.workflow
  const label = (key: string) => workflow?.[key]?.label ?? actionNames[key] ?? key
  const [assignments, assign] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      item.actions.map((k) => [
        k,
        own
          ? (own.assignments?.[k] ?? '')
          : workflow
            ? ''
            : (posts.find((p) => p.id === defaults[k])?.id ?? ''),
      ]),
    ),
  )
  const [readers, read] = useState(
    own?.readers ?? (workflow ? [] : posts.filter((p) => p.id === 'director').map((p) => p.id)),
  )
  const postName = (p: (typeof posts)[number]) =>
    departments.find((d) => d.id === p.department)?.name + ' / ' + p.name

  return (
    <DefinitionForm
      {...props}
      sourceName="公务侯"
      limit={3}
      publishLabel="发布到岗位"
      save={(cmd) =>
        save({
          ...cmd,
          organizationVersion: catalog.organizationVersion,
          assignments: Object.fromEntries(Object.entries(assignments).filter(([, v]) => v)),
          readers,
        })
      }
    >
      <h3>
        办理岗位{' '}
        <small>
          {catalog.company?.name} · 组织 V{catalog.organizationVersion}
        </small>
      </h3>
      {workflow && <p>办理岗和额外查阅岗均可查看本数组的所有单据及数元。请按实际需要分配。</p>}
      <div className="ra-assign">
        {item.actions.map((a, i) => (
          <label key={a}>
            {label(a)}
            {i === 0 ? ' · 责任岗' : ''}
            <select
              aria-label={label(a) + '岗位'}
              required={!!workflow || i === 0}
              disabled={!!own && i === 0}
              value={assignments[a]}
              onChange={(e) => assign({ ...assignments, [a]: e.target.value })}
            >
              <option value="">{workflow || i === 0 ? '请选择' : '暂不分配'}</option>
              {posts.map((p) => (
                <option key={p.id} value={p.id}>
                  {postName(p)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <h3>
        额外查阅岗位 <small>可查完整明细</small>
      </h3>
      <div className="ra-options">
        {posts.map((p) => (
          <label title={postName(p)} key={p.id}>
            <input
              type="checkbox"
              checked={readers.includes(p.id)}
              onChange={() => read(toggle(readers, p.id))}
            />
            {p.name}
          </label>
        ))}
      </div>
    </DefinitionForm>
  )
}
