/// <reference types="vite/client" />
import { useState } from 'react'
import { openPortal, type ResourceEditorProps } from '@ideal-link/array-designer'
import { createRoot } from 'react-dom/client'
import { Plus } from 'lucide-react'
import {
  AdminConsole,
  ResourcePanel,
  DefinitionForm,
  GrantForm,
  adminRequest,
  grantStatus,
} from '@ideal-link/array-designer'
import '@ideal-link/array-designer/style.css'
import { platformRoutes } from '@ideal-link/contracts/platform'
import type {
  ResourceItem,
  ResourceCatalog,
  ResourceRelease,
  Workflow,
} from '@ideal-link/contracts/shared'

const request = adminRequest('platform-admin')
const newItem = (key: string): ResourceItem => ({
  key,
  active: true,
  extend: true,
  actions: key === 'payment' ? ['apply', 'approve', 'review', 'pay'] : ['submit'],
})

type Template = Pick<ResourceRelease, 'fields' | 'label' | 'required'> & { workflow: Workflow }
const templates = Object.values(
  import.meta.glob<Template>('./templates/*.json', { eager: true, import: 'default' }),
)

function ImportMatter({ item, catalog, save, cancel, error }: ResourceEditorProps) {
  return (
    <form
      className="ra-card"
      onSubmit={(e) => {
        e.preventDefault()
        try {
          const input = JSON.parse(String(new FormData(e.currentTarget).get('config')))
          if (
            !input?.workflow ||
            Object.keys(input).some((k) => !['label', 'fields', 'required', 'workflow'].includes(k))
          )
            throw Error()
          void save({
            ...input,
            op: 'publish',
            key: item.key,
            requestId: crypto.randomUUID(),
            sourceVersion: 0,
            revision: catalog.revision,
          })
        } catch {
          error('请提供包含名称、数元、必填项和办理流程的 JSON 配置。')
        }
      }}
    >
      <h2>导入事项配置</h2>
      <p>请核对名称、数元、必填项和办理流程。发布后需逐级授权才能使用。</p>
      <textarea
        name="config"
        required
        aria-label="事项配置"
        rows={20}
        style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical' }}
        defaultValue={JSON.stringify(templates[0], null, 2)}
      />
      <div className="ra-foot">
        <button type="button" onClick={cancel}>
          取消
        </button>
        <button className="ra-primary">发布标准</button>
      </div>
    </form>
  )
}
function Standards() {
  const [draft, setDraft] = useState<{ key: string; template?: Template }>()
  return (
    <AdminConsole
      scope="platform"
      title="共效社"
      role="超级管理员"
      other={{ href: '/product/', label: '公务侯' }}
    >
      <ResourcePanel
        scope="platform"
        title="标准数组"
        description="定义共用数元与业务规则，向公务侯分配可用数组。"
        loadCatalog={() => request<ResourceCatalog>(platformRoutes.platformCatalog)}
        change={(cmd) => request(platformRoutes.platformChange, cmd)}
        published="版本已发布"
        prepare={(items) =>
          items.some((i) => i.key === 'payment') ? items : [newItem('payment'), ...items]
        }
        describeItem={(item) => grantStatus(item, '待发布')}
        createButton={(start, disabled) => (
          <>
            {templates.map((template) => (
              <button
                key={template.label}
                className="ra-add"
                disabled={disabled}
                onClick={() => {
                  const item = newItem('a' + crypto.randomUUID().replaceAll('-', ''))
                  setDraft({ key: item.key, template })
                  start(item)
                }}
              >
                <Plus />
                新建{template.label}事项
              </button>
            ))}
            <button
              className="ra-add"
              disabled={disabled}
              onClick={() => {
                const item = newItem('a' + crypto.randomUUID().replaceAll('-', ''))
                setDraft({ key: item.key })
                start(item)
              }}
            >
              <Plus />
              导入事项配置
            </button>
            <button
              className="ra-add"
              disabled={disabled}
              onClick={() => start(newItem('a' + crypto.randomUUID().replaceAll('-', '')))}
            >
              <Plus />
              新建通用数组
            </button>
          </>
        )}
      >
        {(props) =>
          draft?.key === props.item.key && !props.item.own && !draft.template ? (
            <ImportMatter {...props} />
          ) : (
            <>
              <DefinitionForm
                {...props}
                template={
                  draft?.key === props.item.key && !props.item.own ? draft.template : undefined
                }
                publishLabel="发布标准"
              />
              {props.item.active && props.item.own && <GrantForm {...props} name="公务侯" />}
            </>
          )
        }
      </ResourcePanel>
    </AdminConsole>
  )
}
void openPortal(() => createRoot(document.getElementById('root')!).render(<Standards />))
