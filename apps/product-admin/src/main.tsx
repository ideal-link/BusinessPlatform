import { openPortal } from '@ideal-link/array-designer'
import { createRoot } from 'react-dom/client'
import {
  AdminConsole,
  ResourcePanel,
  DefinitionForm,
  GrantForm,
  adminRequest,
  grantStatus,
} from '@ideal-link/array-designer'
import '@ideal-link/array-designer/style.css'
import { productRoutes } from '@ideal-link/contracts/product'
import type { ResourceCatalog } from '@ideal-link/contracts/shared'

const request = adminRequest('product-admin')

function ProductArrays() {
  return (
    <AdminConsole
      scope="product"
      title="公务侯"
      role="产品管理员"
      other={{ href: '/platform/', label: '共效社' }}
    >
      <ResourcePanel
        scope="product"
        title="平台数组"
        description="采用共效社发布的标准，补充产品数元并授权给企业。"
        loadCatalog={() => request<ResourceCatalog>(productRoutes.productCatalog)}
        change={(cmd) => request(productRoutes.productChange, cmd)}
        published="版本已发布"
        empty={
          <>
            <p>请在共效社后台发布数组并授权，返回后刷新。</p>
            <a href="/platform/">前往上级后台 →</a>
          </>
        }
        describeItem={(item) => grantStatus(item, '待采用')}
      >
        {(props) => (
          <>
            <DefinitionForm {...props} sourceName="共效社" publishLabel="发布平台版本" />
            {props.item.active && props.item.own && <GrantForm {...props} name="企业" />}
          </>
        )}
      </ResourcePanel>
    </AdminConsole>
  )
}
void openPortal(() => createRoot(document.getElementById('root')!).render(<ProductArrays />))
