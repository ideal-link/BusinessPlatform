import { openPortal } from '@ideal-link/array-designer'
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
import type { ResourceItem, ResourceCatalog } from '@ideal-link/contracts/shared'

const request = adminRequest('platform-admin')
const newItem = (key: string): ResourceItem => ({
  key,
  active: true,
  extend: true,
  actions: key === 'payment' ? ['apply', 'approve', 'review', 'pay'] : ['submit'],
})

function Standards() {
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
          <button
            className="ra-add"
            disabled={disabled}
            onClick={() => start(newItem('a' + crypto.randomUUID().replaceAll('-', '')))}
          >
            <Plus />
            新建通用数组
          </button>
        )}
      >
        {(props) => (
          <>
            <DefinitionForm {...props} publishLabel="发布标准" />
            {props.item.active && props.item.own && <GrantForm {...props} name="公务侯" />}
          </>
        )}
      </ResourcePanel>
    </AdminConsole>
  )
}
void openPortal(() => createRoot(document.getElementById('root')!).render(<Standards />))
