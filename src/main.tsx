import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { initTheme } from './theme'
import './styles.css'
import './effects.css'

/* 在 React 挂载前就把主题定下来。
   若等到组件里再设置，首屏会先按默认（浅色）渲染一次再切过去，也就是"白闪一下"。 */
initTheme()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
