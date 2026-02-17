import { useState } from 'react'
import alphaHedgeLogo from './assets/alpha-hedge.png'
import Navbar from './components/Navbar'
import Home from './components/Home'
import Dashboard from './components/Dashboard'
import SpreadAnalyzer from './components/SpreadAnalyzer'
import ExposureAnalyzer from './components/ExposureAnalyzer'
import OptionChain from './components/OptionChain'
import RatioSpreadAnalyzer from './components/RatioSpreadAnalyzer'
import Profile from './components/Profile'
import OIPane from './components/OIPane'
import MTMAnalyzerPage from './components/MTMAnalyzerPage'

export type AnalyzerTab = 'spread' | 'ratiospread' | 'exposure'
export type ViewType = 'home' | 'dashboard' | 'analyzer' | 'optionchain' | 'profile' | 'oipane' | 'mtm'

function App() {
  const [currentView, setCurrentView] = useState<ViewType>('home')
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
              gap: '2px',
              borderBottom: `1px solid ${theme === 'light' ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.07)'}`,
              background: theme === 'light' ? '#ffffff' : '#0d0d0d',
              padding: '0 1.5rem',
              height: '40px',
            }}>
              {(['spread', 'ratiospread', 'exposure'] as AnalyzerTab[]).map(tab => {
                const label = tab === 'spread' ? 'Spread Analyzer' : tab === 'ratiospread' ? 'Ratio Spread' : 'Exposure Analyzer'
                const isActive = analyzerTab === tab
                return (
                  <button
                    key={tab}
                    onClick={() => setAnalyzerTab(tab)}
                    style={{
                      position: 'relative',
                      height: '40px',
                      padding: '0 16px',
                      fontSize: '12px',
                      fontWeight: isActive ? '600' : '400',
                      color: isActive
                        ? '#0a84ff'
                        : (theme === 'light' ? '#6b7280' : '#6b7280'),
                      background: 'transparent',
                      border: 'none',
                      borderBottom: isActive ? '2px solid #0a84ff' : '2px solid transparent',
                      borderRadius: 0,
                      cursor: 'pointer',
                      transition: 'color 0.15s ease, border-color 0.15s ease',
                      whiteSpace: 'nowrap',
                      letterSpacing: '0.01em',
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            {/* Tab content — sub-components have paddingTop:50px for navbar; add 40px more for sub-tab bar */}
            <div style={{ flex: 1, overflow: 'hidden', paddingTop: '40px' }}>
              {analyzerTab === 'spread' && <SpreadAnalyzer theme={theme} />}
              {analyzerTab === 'ratiospread' && <RatioSpreadAnalyzer theme={theme} onNavigate={setCurrentView} />}
              {analyzerTab === 'exposure' && <ExposureAnalyzer theme={theme} />}
            </div>
          </div>
        )
      case 'optionchain':
        return <OptionChain theme={theme} />
      case 'profile':
        return <Profile theme={theme} />
      case 'mtm':
        return <MTMAnalyzerPage theme={theme} />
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

      {/* Watermark — fixed bottom-right, all views */}
      <div style={{
        position: 'fixed',
        bottom: '16px',
        right: '16px',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        gap: '7px',
        pointerEvents: 'none',
        opacity: 0.65,
      }}>
        <img
          src={alphaHedgeLogo}
          alt="AlphaHedge"
          style={{
            width: '28px',
            height: '28px',
            borderRadius: '50%',
            objectFit: 'cover',
          }}
        />
        <span style={{
          fontSize: '12px',
          fontWeight: '600',
          color: theme === 'light' ? '#000000' : '#ffffff',
          letterSpacing: '0.5px',
        }}>
          AlphaHedge
        </span>
      </div>
    </div>
  )
}

export default App
