import { useState, useEffect } from 'react';
import alphaHedgeLogo from '../assets/alpha-hedge.png';
import { useAppSelector } from '../store';
import { selectSubscribedKeys } from '../store/slices/subscriptionSlice';

function isMarketOpen(): boolean {
  const now = new Date();
  const hours = now.getHours();
  const minutes = now.getMinutes();
  const currentTime = hours * 60 + minutes;
  const marketOpen = 9 * 60 + 15;  // 9:15 AM
  const marketClose = 15 * 60 + 30; // 3:30 PM
  return currentTime >= marketOpen && currentTime <= marketClose;
}

interface NavbarProps {
  currentView: 'home' | 'dashboard' | 'spread' | 'exposure' | 'optionchain' | 'ratiospread' | 'profile' | 'oipane';
  onNavigate: (view: 'home' | 'dashboard' | 'spread' | 'exposure' | 'optionchain' | 'ratiospread' | 'profile' | 'oipane') => void;
  isMcxEnabled: boolean;
  onMcxToggle: (enabled: boolean) => void;
  theme: 'light' | 'dark';
  onThemeToggle: (theme: 'light' | 'dark') => void;
}

export default function Navbar({ currentView, onNavigate, isMcxEnabled, onMcxToggle, theme, onThemeToggle }: NavbarProps) {
  const [isLive, setIsLive] = useState(isMarketOpen());
  const [showSettings, setShowSettings] = useState(false);
  const subscribedKeys = useAppSelector(selectSubscribedKeys);

  useEffect(() => {
    const checkMarketStatus = () => setIsLive(isMarketOpen());
    const interval = setInterval(checkMarketStatus, 60000); // Check every minute
    return () => clearInterval(interval);
  }, []);

  // Close settings modal when clicking outside
  useEffect(() => {
    if (!showSettings) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      // Check if click is outside the modal
      if (!target.closest('[data-settings-modal]') && !target.closest('[data-settings-button]')) {
        setShowSettings(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showSettings]);

  // Calculate subscription stats
  const totalKeys = Object.keys(subscribedKeys).length;
  const keysWithMultipleSubscribers = Object.entries(subscribedKeys).filter(
    ([_, record]) => record.refCount > 1
  ).length;
  const totalSubscribers = Object.values(subscribedKeys).reduce(
    (sum, record) => sum + record.refCount,
    0
  );

  const navbarBg = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const borderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  const textColor = theme === 'light' ? '#000000' : '#ffffff';
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';
  const subtleBg = theme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)';

  return (
    <nav style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      height: '50px',
      background: navbarBg,
      borderBottom: `1px solid ${borderColor}`,
      zIndex: 1000,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '0 1.5rem',
      gap: '2rem',
      transition: 'background-color 0.3s ease'
    }}>
      {/* Logo and Navigation Links */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem' }}>
        {/* Logo */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <img
            src={alphaHedgeLogo}
            alt="Optionology Logo"
            style={{
              height: '46px',
              width: '46px',
              borderRadius: '50%',
              objectFit: 'cover',
              border: '2px solid rgba(255, 255, 255, 0.15)',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)'
            }}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <span style={{
              fontSize: '16px',
              fontWeight: '600',
              color: textColor,
              letterSpacing: '0.5px'
            }}>
              optionology
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                backgroundColor: isLive ? '#22c55e' : '#ef4444',
                boxShadow: isLive ? '0 0 6px #22c55e' : '0 0 6px #ef4444'
              }}></span>
              <span style={{
                fontSize: '10px',
                fontWeight: '500',
                color: isLive ? '#22c55e' : '#ef4444',
                textTransform: 'uppercase',
                letterSpacing: '0.5px'
              }}>
                {isLive ? 'Live' : 'Offline'}
              </span>
            </div>
          </div>
        </div>
        {/* Navigation Links */}
        <div style={{
          display: 'flex',
          gap: '0.5rem',
          alignItems: 'center',
          background: subtleBg,
          padding: '4px',
          borderRadius: '8px',
          border: `1px solid ${theme === 'light' ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.06)'}`
        }}>
          <button onClick={() => onNavigate('home')} style={{
            color: currentView === 'home' ? textColor : subtleTextColor,
            textDecoration: 'none',
            fontSize: '13px',
            fontWeight: '500',
            padding: '8px 14px',
            borderRadius: '6px',
            background: currentView === 'home'
              ? theme === 'light'
                ? 'linear-gradient(135deg, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.04) 100%)'
                : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'transparent',
            backdropFilter: currentView === 'home' ? 'blur(10px)' : 'none',
            transition: 'all 0.2s ease',
            border: currentView === 'home'
              ? theme === 'light' ? '1px solid rgba(0, 0, 0, 0.12)' : '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid transparent',
            cursor: 'pointer',
            boxShadow: currentView === 'home' ? '0 2px 8px rgba(0, 0, 0, 0.2)' : 'none'
          }}>
            Home
          </button>
          <button onClick={() => onNavigate('dashboard')} style={{
            color: currentView === 'dashboard' ? textColor : subtleTextColor,
            textDecoration: 'none',
            fontSize: '13px',
            fontWeight: '500',
            padding: '8px 14px',
            borderRadius: '6px',
            background: currentView === 'dashboard'
              ? theme === 'light'
                ? 'linear-gradient(135deg, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.04) 100%)'
                : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'transparent',
            backdropFilter: currentView === 'dashboard' ? 'blur(10px)' : 'none',
            transition: 'all 0.2s ease',
            border: currentView === 'dashboard'
              ? theme === 'light' ? '1px solid rgba(0, 0, 0, 0.12)' : '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid transparent',
            cursor: 'pointer',
            boxShadow: currentView === 'dashboard' ? '0 2px 8px rgba(0, 0, 0, 0.2)' : 'none'
          }}>
            Dashboard
          </button>
          <button onClick={() => onNavigate('spread')} style={{
            color: currentView === 'spread' ? textColor : subtleTextColor,
            textDecoration: 'none',
            fontSize: '13px',
            fontWeight: '500',
            padding: '8px 14px',
            borderRadius: '6px',
            background: currentView === 'spread'
              ? theme === 'light'
                ? 'linear-gradient(135deg, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.04) 100%)'
                : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'transparent',
            backdropFilter: currentView === 'spread' ? 'blur(10px)' : 'none',
            transition: 'all 0.2s ease',
            border: currentView === 'spread'
              ? theme === 'light' ? '1px solid rgba(0, 0, 0, 0.12)' : '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid transparent',
            cursor: 'pointer',
            boxShadow: currentView === 'spread' ? '0 2px 8px rgba(0, 0, 0, 0.2)' : 'none'
          }}>
            Spread Analyzer
          </button>
          <button onClick={() => onNavigate('exposure')} style={{
            color: currentView === 'exposure' ? textColor : subtleTextColor,
            textDecoration: 'none',
            fontSize: '13px',
            fontWeight: '500',
            padding: '8px 14px',
            borderRadius: '6px',
            background: currentView === 'exposure'
              ? theme === 'light'
                ? 'linear-gradient(135deg, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.04) 100%)'
                : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'transparent',
            backdropFilter: currentView === 'exposure' ? 'blur(10px)' : 'none',
            transition: 'all 0.2s ease',
            border: currentView === 'exposure'
              ? theme === 'light' ? '1px solid rgba(0, 0, 0, 0.12)' : '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid transparent',
            cursor: 'pointer',
            boxShadow: currentView === 'exposure' ? '0 2px 8px rgba(0, 0, 0, 0.2)' : 'none'
          }}>
            Exposure Analyzer
          </button>
          <button onClick={() => onNavigate('optionchain')} style={{
            color: currentView === 'optionchain' ? textColor : subtleTextColor,
            textDecoration: 'none',
            fontSize: '13px',
            fontWeight: '500',
            padding: '8px 14px',
            borderRadius: '6px',
            background: currentView === 'optionchain'
              ? theme === 'light'
                ? 'linear-gradient(135deg, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.04) 100%)'
                : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'transparent',
            backdropFilter: currentView === 'optionchain' ? 'blur(10px)' : 'none',
            transition: 'all 0.2s ease',
            border: currentView === 'optionchain'
              ? theme === 'light' ? '1px solid rgba(0, 0, 0, 0.12)' : '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid transparent',
            cursor: 'pointer',
            boxShadow: currentView === 'optionchain' ? '0 2px 8px rgba(0, 0, 0, 0.2)' : 'none'
          }}>
            Option Chain
          </button>
          <button onClick={() => onNavigate('ratiospread')} style={{
            color: currentView === 'ratiospread' ? textColor : subtleTextColor,
            textDecoration: 'none',
            fontSize: '13px',
            fontWeight: '500',
            padding: '8px 14px',
            borderRadius: '6px',
            background: currentView === 'ratiospread'
              ? theme === 'light'
                ? 'linear-gradient(135deg, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.04) 100%)'
                : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'transparent',
            backdropFilter: currentView === 'ratiospread' ? 'blur(10px)' : 'none',
            transition: 'all 0.2s ease',
            border: currentView === 'ratiospread'
              ? theme === 'light' ? '1px solid rgba(0, 0, 0, 0.12)' : '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid transparent',
            cursor: 'pointer',
            boxShadow: currentView === 'ratiospread' ? '0 2px 8px rgba(0, 0, 0, 0.2)' : 'none'
          }}>
            Ratio Spread Analyzer
          </button>
          <button onClick={() => onNavigate('oipane')} style={{
            color: currentView === 'oipane' ? textColor : subtleTextColor,
            textDecoration: 'none',
            fontSize: '13px',
            fontWeight: '500',
            padding: '8px 14px',
            borderRadius: '6px',
            background: currentView === 'oipane'
              ? theme === 'light'
                ? 'linear-gradient(135deg, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.04) 100%)'
                : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'transparent',
            backdropFilter: currentView === 'oipane' ? 'blur(10px)' : 'none',
            transition: 'all 0.2s ease',
            border: currentView === 'oipane'
              ? theme === 'light' ? '1px solid rgba(0, 0, 0, 0.12)' : '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid transparent',
            cursor: 'pointer',
            boxShadow: currentView === 'oipane' ? '0 2px 8px rgba(0, 0, 0, 0.2)' : 'none'
          }}>
            OI Pane
          </button>
          <button onClick={() => onNavigate('profile')} style={{
            color: currentView === 'profile' ? textColor : subtleTextColor,
            textDecoration: 'none',
            fontSize: '13px',
            fontWeight: '500',
            padding: '8px 14px',
            borderRadius: '6px',
            background: currentView === 'profile'
              ? theme === 'light'
                ? 'linear-gradient(135deg, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.04) 100%)'
                : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'transparent',
            backdropFilter: currentView === 'profile' ? 'blur(10px)' : 'none',
            transition: 'all 0.2s ease',
            border: currentView === 'profile'
              ? theme === 'light' ? '1px solid rgba(0, 0, 0, 0.12)' : '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid transparent',
            cursor: 'pointer',
            boxShadow: currentView === 'profile' ? '0 2px 8px rgba(0, 0, 0, 0.2)' : 'none'
          }}>
            Profile
          </button>
        </div>
      </div>

      {/* Right side: Theme Toggle, MCX Toggle and Settings */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
        {/* Theme Toggle */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.75rem'
        }}>
          <span style={{
            fontSize: '13px',
            fontWeight: '500',
            color: '#9ca3af'
          }}>
            Theme
          </span>
          <label style={{
            position: 'relative',
            display: 'inline-block',
            width: '48px',
            height: '24px',
            cursor: 'pointer'
          }}>
            <input
              type="checkbox"
              checked={theme === 'light'}
              onChange={(e) => onThemeToggle(e.target.checked ? 'light' : 'dark')}
              style={{
                opacity: 0,
                width: 0,
                height: 0
              }}
            />
            <span style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: theme === 'light' ? '#fbbf24' : '#1e293b',
              borderRadius: '24px',
              transition: 'background-color 0.3s',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 4px'
            }}>
              {/* Sun Icon */}
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill={theme === 'light' ? '#ffffff' : '#64748b'}
                style={{ transition: 'fill 0.3s', marginLeft: '2px' }}
              >
                <circle cx="12" cy="12" r="5"/>
                <line x1="12" y1="1" x2="12" y2="3" stroke={theme === 'light' ? '#ffffff' : '#64748b'} strokeWidth="2"/>
                <line x1="12" y1="21" x2="12" y2="23" stroke={theme === 'light' ? '#ffffff' : '#64748b'} strokeWidth="2"/>
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" stroke={theme === 'light' ? '#ffffff' : '#64748b'} strokeWidth="2"/>
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" stroke={theme === 'light' ? '#ffffff' : '#64748b'} strokeWidth="2"/>
                <line x1="1" y1="12" x2="3" y2="12" stroke={theme === 'light' ? '#ffffff' : '#64748b'} strokeWidth="2"/>
                <line x1="21" y1="12" x2="23" y2="12" stroke={theme === 'light' ? '#ffffff' : '#64748b'} strokeWidth="2"/>
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" stroke={theme === 'light' ? '#ffffff' : '#64748b'} strokeWidth="2"/>
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" stroke={theme === 'light' ? '#ffffff' : '#64748b'} strokeWidth="2"/>
              </svg>
              {/* Moon Icon */}
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill={theme === 'dark' ? '#ffffff' : '#64748b'}
                style={{ transition: 'fill 0.3s', marginRight: '2px' }}
              >
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
              </svg>
              {/* Toggle Ball */}
              <span style={{
                position: 'absolute',
                height: '18px',
                width: '18px',
                left: theme === 'light' ? '26px' : '3px',
                bottom: '2px',
                backgroundColor: '#ffffff',
                borderRadius: '50%',
                transition: 'left 0.3s',
                boxShadow: '0 2px 4px rgba(0, 0, 0, 0.2)'
              }}></span>
            </span>
          </label>
        </div>

        {/* Settings Icon */}
        <button
          data-settings-button
          onClick={() => setShowSettings(!showSettings)}
          style={{
            background: showSettings ? 'rgba(10, 132, 255, 0.2)' : theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.05)',
            border: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.1)',
            borderRadius: '6px',
            padding: '6px 10px',
            cursor: 'pointer',
            transition: 'all 0.2s',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            position: 'relative'
          }}
          title="WebSocket Subscription Stats"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke={showSettings ? '#0a84ff' : subtleTextColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="3"></circle>
            <path d="M12 1v6m0 6v6m0-18a11 11 0 1 0 0 22 11 11 0 0 0 0-22z"></path>
            <path d="M16.24 7.76l-2.12 2.12m-4.24 4.24l-2.12 2.12m8.48 0l-2.12-2.12m-4.24-4.24l-2.12-2.12"></path>
          </svg>
          <span style={{
            fontSize: '11px',
            fontWeight: '600',
            color: showSettings ? '#0a84ff' : subtleTextColor
          }}>
            {totalKeys}
          </span>
          {keysWithMultipleSubscribers > 0 && (
            <span style={{
              position: 'absolute',
              top: '-4px',
              right: '-4px',
              background: '#fbbf24',
              borderRadius: '50%',
              width: '8px',
              height: '8px',
              boxShadow: '0 0 4px rgba(251, 191, 36, 0.6)'
            }}></span>
          )}
        </button>

        {/* MCX Toggle */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.75rem'
        }}>
          <span style={{
            fontSize: '13px',
            fontWeight: '500',
            color: subtleTextColor
          }}>
            MCX
          </span>
          <label style={{
            position: 'relative',
            display: 'inline-block',
            width: '48px',
            height: '24px',
            cursor: 'pointer'
          }}>
            <input
              type="checkbox"
              checked={isMcxEnabled}
              onChange={(e) => onMcxToggle(e.target.checked)}
              style={{
                opacity: 0,
                width: 0,
                height: 0
              }}
            />
            <span style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: isMcxEnabled ? '#0a84ff' : theme === 'light' ? 'rgba(0, 0, 0, 0.2)' : 'rgba(255, 255, 255, 0.2)',
              borderRadius: '24px',
              transition: 'background-color 0.3s',
              border: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.1)'
            }}>
              <span style={{
                position: 'absolute',
                height: '18px',
                width: '18px',
                left: isMcxEnabled ? '26px' : '3px',
                bottom: '2px',
                backgroundColor: '#ffffff',
                borderRadius: '50%',
                transition: 'left 0.3s',
                boxShadow: '0 2px 4px rgba(0, 0, 0, 0.2)'
              }}></span>
            </span>
          </label>
        </div>
      </div>

      {/* Settings Modal */}
      {showSettings && (
        <div
          data-settings-modal
          style={{
            position: 'fixed',
            top: '60px',
            right: '1.5rem',
            width: '500px',
            maxHeight: '80vh',
            background: theme === 'light' ? '#ffffff' : '#1a1a1a',
            border: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.1)',
            borderRadius: '12px',
            boxShadow: '0 8px 32px rgba(0, 0, 0, 0.4)',
            zIndex: 1001,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column'
          }}
        >
          {/* Header */}
          <div style={{
            padding: '1rem 1.25rem',
            borderBottom: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.1)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}>
            <h3 style={{ margin: 0, fontSize: '14px', fontWeight: '600', color: textColor }}>
              WebSocket Subscriptions
            </h3>
            <button
              onClick={() => setShowSettings(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: subtleTextColor,
                cursor: 'pointer',
                fontSize: '20px',
                padding: '0',
                lineHeight: '1'
              }}
            >
              ×
            </button>
          </div>

          {/* Stats Summary */}
          <div style={{
            padding: '1rem 1.25rem',
            borderBottom: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.1)',
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '1rem'
          }}>
            <div style={{
              background: 'rgba(10, 132, 255, 0.1)',
              border: '1px solid rgba(10, 132, 255, 0.2)',
              borderRadius: '8px',
              padding: '0.75rem',
              textAlign: 'center'
            }}>
              <div style={{ fontSize: '24px', fontWeight: '700', color: '#0a84ff' }}>
                {totalKeys}
              </div>
              <div style={{ fontSize: '10px', color: '#9ca3af', marginTop: '4px' }}>
                Total Keys
              </div>
            </div>
            <div style={{
              background: 'rgba(34, 197, 94, 0.1)',
              border: '1px solid rgba(34, 197, 94, 0.2)',
              borderRadius: '8px',
              padding: '0.75rem',
              textAlign: 'center'
            }}>
              <div style={{ fontSize: '24px', fontWeight: '700', color: '#22c55e' }}>
                {totalSubscribers}
              </div>
              <div style={{ fontSize: '10px', color: '#9ca3af', marginTop: '4px' }}>
                Total Subs
              </div>
            </div>
            <div style={{
              background: keysWithMultipleSubscribers > 0 ? 'rgba(251, 191, 36, 0.1)' : 'rgba(255, 255, 255, 0.05)',
              border: keysWithMultipleSubscribers > 0 ? '1px solid rgba(251, 191, 36, 0.2)' : '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: '8px',
              padding: '0.75rem',
              textAlign: 'center'
            }}>
              <div style={{
                fontSize: '24px',
                fontWeight: '700',
                color: keysWithMultipleSubscribers > 0 ? '#fbbf24' : '#9ca3af'
              }}>
                {keysWithMultipleSubscribers}
              </div>
              <div style={{ fontSize: '10px', color: '#9ca3af', marginTop: '4px' }}>
                Shared Keys
              </div>
            </div>
          </div>

          {/* Keys List */}
          <div style={{
            flex: 1,
            overflowY: 'auto',
            padding: '1rem 1.25rem'
          }}>
            <div style={{ fontSize: '12px', fontWeight: '600', color: subtleTextColor, marginBottom: '0.75rem' }}>
              Subscribed Instrument Keys
            </div>
            {Object.entries(subscribedKeys).length === 0 ? (
              <div style={{
                textAlign: 'center',
                padding: '2rem',
                color: '#6b7280',
                fontSize: '12px'
              }}>
                No active subscriptions
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {Object.entries(subscribedKeys).map(([key, record]) => (
                  <div
                    key={key}
                    style={{
                      background: theme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)',
                      border: record.refCount > 1
                        ? '1px solid rgba(251, 191, 36, 0.3)'
                        : theme === 'light' ? '1px solid rgba(0, 0, 0, 0.08)' : '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: '6px',
                      padding: '0.75rem',
                      fontSize: '11px'
                    }}
                  >
                    <div style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '0.5rem'
                    }}>
                      <code style={{
                        color: textColor,
                        fontFamily: 'monospace',
                        fontSize: '11px',
                        wordBreak: 'break-all'
                      }}>
                        {key}
                      </code>
                      <span style={{
                        background: record.refCount > 1 ? 'rgba(251, 191, 36, 0.2)' : 'rgba(10, 132, 255, 0.2)',
                        color: record.refCount > 1 ? '#fbbf24' : '#0a84ff',
                        padding: '2px 8px',
                        borderRadius: '12px',
                        fontSize: '10px',
                        fontWeight: '600',
                        marginLeft: '8px',
                        whiteSpace: 'nowrap'
                      }}>
                        ×{record.refCount}
                      </span>
                    </div>
                    <div style={{ color: '#6b7280', fontSize: '10px' }}>
                      Subscribers: {record.subscriberIds.join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <style>{`
        nav button:hover {
          background: ${theme === 'light' ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.12)'} !important;
          color: ${textColor} !important;
        }
      `}</style>
    </nav>
  );
}
