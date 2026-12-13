import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import UpdateBanner from './UpdateBanner.jsx'
import RefreshButton from './RefreshButton.jsx'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
    <UpdateBanner />
    <RefreshButton />
  </React.StrictMode>,
)
