import { createRoot } from 'react-dom/client'
import { AdminConsole } from '@ideal-link/array-designer'
import '@ideal-link/array-designer/style.css'

createRoot(document.getElementById('root')!).render(<AdminConsole scope="platform" />)
