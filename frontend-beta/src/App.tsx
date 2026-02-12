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

export type AnalyzerTab = 'spread' | 'ratiospread' | 'exposure'

function App() {
  const [currentView, setCurrentView] = useState<'home' | 'dashboard' | 'analyzer' | 'optionchain' | 'profile' | 'oipane'>('home')
  const [analyzerTab, setAnalyzerTab] = useState<AnalyzerTab>('spread')
  const [isMcxEnabled, setIsMcxEnabled] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>('dark')

  const renderView = () => {
    switch (currentView) {
      case 'home':
        return <Home theme={theme} />
      case 'dashboard':
        return <Dashboard isMcxEnabled={isMcxEnabled} theme={theme} />
      case 'analyzer':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: theme === 'light' ? '#f8f9fa' : '#0a0a0a' }}>
            {/* Sub-tab bar — sits right below the fixed navbar */}
            <div style={{
              position: 'fixed',
              top: '50px',
              left: 0,
              right: 0,
              zIndex: 999,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              borderBottom: `1px solid ${theme === 'light' ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)'}`,
              background: theme === 'light' ? '#ffffff' : '#111111',
              padding: '6px 1.5rem',
            }}>
              {(['spread', 'ratiospread', 'exposure'] as AnalyzerTab[]).map(tab => {
                const label = tab === 'spread' ? 'Spread Analyzer' : tab === 'ratiospread' ? 'Ratio Spread' : 'Exposure Analyzer'
                const isActive = analyzerTab === tab
                return (
                  <button
                    key={tab}
                    onClick={() => setAnalyzerTab(tab)}
                    style={{
                      padding: '6px 14px',
                      fontSize: '12px',
                      fontWeight: '500',
                      color: isActive
                        ? '#ffffff'
                        : (theme === 'light' ? '#6b7280' : '#9ca3af'),
                      background: isActive
                        ? '#0a84ff'
                        : (theme === 'light' ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.06)'),
                      border: isActive
                        ? '1px solid #0a84ff'
                        : `1px solid ${theme === 'light' ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.1)'}`,
                      borderRadius: '6px',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            {/* Tab content — sub-components have paddingTop:50px for navbar; add 42px more for sub-tab bar */}
            <div style={{ flex: 1, overflow: 'hidden', paddingTop: '42px' }}>
              {analyzerTab === 'spread' && <SpreadAnalyzer theme={theme} />}
              {analyzerTab === 'ratiospread' && <RatioSpreadAnalyzer theme={theme} />}
              {analyzerTab === 'exposure' && <ExposureAnalyzer theme={theme} />}
            </div>
          </div>
        )
      case 'optionchain':
        return <OptionChain theme={theme} />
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
