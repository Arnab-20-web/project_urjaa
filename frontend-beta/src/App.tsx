import { useState } from 'react'
import Navbar from './components/Navbar'
import Home from './components/Home'
import Dashboard from './components/Dashboard'
import SpreadAnalyzer from './components/SpreadAnalyzer'
import ExposureAnalyzer from './components/ExposureAnalyzer'
import OptionChain from './components/OptionChain'
import RatioSpreadAnalyzer from './components/RatioSpreadAnalyzer'
import Profile from './components/Profile'
import OIPane from './components/OIPane'

function App() {
  const [currentView, setCurrentView] = useState<'home' | 'dashboard' | 'spread' | 'exposure' | 'optionchain' | 'ratiospread' | 'profile' | 'oipane'>('home')
  const [isMcxEnabled, setIsMcxEnabled] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>('dark')

  const renderView = () => {
    switch (currentView) {
      case 'home':
        return <Home theme={theme} />
      case 'dashboard':
        return <Dashboard isMcxEnabled={isMcxEnabled} theme={theme} />
      case 'spread':
        return <SpreadAnalyzer theme={theme} />
      case 'exposure':
        return <ExposureAnalyzer theme={theme} />
      case 'optionchain':
        return <OptionChain theme={theme} />
      case 'ratiospread':
        return <RatioSpreadAnalyzer theme={theme} />
      case 'profile':
        return <Profile theme={theme} />
      case 'oipane':
        return <OIPane theme={theme} />
      default:
        return <Home theme={theme} />
    }
  }

  return (
    <div style={{
      backgroundColor: theme === 'light' ? '#f8f9fa' : '#0a0a0a',
      minHeight: '100vh',
      transition: 'background-color 0.3s ease'
    }}>
      <Navbar
        currentView={currentView}
        onNavigate={setCurrentView}
        isMcxEnabled={isMcxEnabled}
        onMcxToggle={setIsMcxEnabled}
        theme={theme}
        onThemeToggle={setTheme}
      />
      {renderView()}
    </div>
  )
}

export default App
