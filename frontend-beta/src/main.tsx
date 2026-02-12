import React from 'react'
import ReactDOM from 'react-dom/client'
import { Provider } from 'react-redux'
import { store } from './store'
import App from './App'
import MTMAnalyzerPage from './components/MTMAnalyzerPage'
import './index.css'
import '@finos/perspective-viewer/dist/css/themes.css'

// Check if this is a standalone MTM Analyzer page (opened in new tab)
const urlParams = new URLSearchParams(window.location.search)
const isMTMAnalyzerView = urlParams.get('view') === 'mtm-analyzer'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Provider store={store}>
      {isMTMAnalyzerView ? <MTMAnalyzerPage /> : <App />}
    </Provider>
  </React.StrictMode>,
)
