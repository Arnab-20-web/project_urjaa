import { useEffect, useState } from 'react';
import { useMarketDataStore } from '../stores/useMarketDataStore';

interface SubscriptionSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentComponentKeys: string[];
  componentName: string;
}

interface ComponentSubscription {
  name: string;
  keysCount: number;
  keys: string[];
  isActive: boolean;
}

const SUBSCRIPTION_LIMIT = 1500;

export default function SubscriptionSettingsModal({
  isOpen,
  onClose,
  currentComponentKeys,
  componentName
}: SubscriptionSettingsModalProps) {
  const subscribedInstrumentKeys = useMarketDataStore((state) => state.subscribedInstrumentKeys);
  const wsRefCount = 1; // single connection per component now
  const [componentSubscriptions, setComponentSubscriptions] = useState<ComponentSubscription[]>([]);

  useEffect(() => {
    if (!isOpen) return;

    // Analyze subscriptions from different components
    // In a real scenario, we'd track this per-component in the store
    // For now, we'll infer based on what we know

    const subscriptions: ComponentSubscription[] = [];

    // Current component subscription
    if (currentComponentKeys.length > 0) {
      subscriptions.push({
        name: componentName,
        keysCount: currentComponentKeys.length,
        keys: currentComponentKeys,
        isActive: true
      });
    }

    // Check if there are other subscriptions (based on ref count)
    if (wsRefCount > 1) {
      // There are other components subscribed
      // We can infer which keys are shared vs unique
      const currentKeysSet = new Set(currentComponentKeys);
      const otherKeys = subscribedInstrumentKeys.filter(key => !currentKeysSet.has(key));

      if (otherKeys.length > 0) {
        subscriptions.push({
          name: componentName === 'OptionChain' ? 'SpreadAnalyzer' : 'OptionChain',
          keysCount: otherKeys.length,
          keys: otherKeys,
          isActive: true
        });
      }
    }

    setComponentSubscriptions(subscriptions);
  }, [isOpen, currentComponentKeys, subscribedInstrumentKeys, wsRefCount, componentName]);

  if (!isOpen) return null;

  // Calculate statistics
  const totalSubscribed = subscribedInstrumentKeys.length;
  const remainingCapacity = SUBSCRIPTION_LIMIT - totalSubscribed;
  const usagePercentage = (totalSubscribed / SUBSCRIPTION_LIMIT) * 100;

  // Find common keys between components
  const findCommonKeys = (): string[] => {
    if (componentSubscriptions.length < 2) return [];

    const secondSet = new Set(componentSubscriptions[1].keys);

    return componentSubscriptions[0].keys.filter(key => secondSet.has(key));
  };

  const commonKeys = findCommonKeys();

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={onClose}
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.7)',
          zIndex: 9998,
          backdropFilter: 'blur(4px)'
        }}
      />

      {/* Modal */}
      <div style={{
        position: 'fixed',
        top: '50%',
        left: '50%',
        transform: 'translate(-50%, -50%)',
        background: '#1a1a1a',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        borderRadius: '12px',
        padding: '1.5rem',
        maxWidth: '800px',
        width: '90%',
        maxHeight: '80vh',
        overflow: 'auto',
        zIndex: 9999,
        boxShadow: '0 20px 60px rgba(0, 0, 0, 0.5)'
      }}>
        {/* Header */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1.5rem',
          borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
          paddingBottom: '1rem'
        }}>
          <h2 style={{
            margin: 0,
            fontSize: '18px',
            fontWeight: '600',
            color: '#ffffff'
          }}>
            WebSocket Subscription Settings
          </h2>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#9ca3af',
              fontSize: '24px',
              cursor: 'pointer',
              padding: '0',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: '4px',
              transition: 'all 0.2s'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'rgba(255, 255, 255, 0.1)';
              e.currentTarget.style.color = '#ffffff';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent';
              e.currentTarget.style.color = '#9ca3af';
            }}
          >
            ×
          </button>
        </div>

        {/* Subscription Overview */}
        <div style={{
          background: 'rgba(59, 130, 246, 0.1)',
          border: '1px solid rgba(59, 130, 246, 0.3)',
          borderRadius: '8px',
          padding: '1rem',
          marginBottom: '1.5rem'
        }}>
          <h3 style={{
            margin: '0 0 0.75rem 0',
            fontSize: '14px',
            fontWeight: '600',
            color: '#3b82f6'
          }}>
            Subscription Overview
          </h3>

          <div style={{ display: 'flex', gap: '2rem', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: '11px', color: '#9ca3af', marginBottom: '0.25rem' }}>
                Total Subscribed
              </div>
              <div style={{ fontSize: '20px', fontWeight: '700', color: '#ffffff' }}>
                {totalSubscribed.toLocaleString()}
              </div>
            </div>

            <div>
              <div style={{ fontSize: '11px', color: '#9ca3af', marginBottom: '0.25rem' }}>
                Limit
              </div>
              <div style={{ fontSize: '20px', fontWeight: '700', color: '#ffffff' }}>
                {SUBSCRIPTION_LIMIT.toLocaleString()}
              </div>
            </div>

            <div>
              <div style={{ fontSize: '11px', color: '#9ca3af', marginBottom: '0.25rem' }}>
                Remaining
              </div>
              <div style={{
                fontSize: '20px',
                fontWeight: '700',
                color: remainingCapacity < 100 ? '#ef4444' : '#22c55e'
              }}>
                {remainingCapacity.toLocaleString()}
              </div>
            </div>

            <div>
              <div style={{ fontSize: '11px', color: '#9ca3af', marginBottom: '0.25rem' }}>
                Active Components
              </div>
              <div style={{ fontSize: '20px', fontWeight: '700', color: '#ffffff' }}>
                {wsRefCount}
              </div>
            </div>
          </div>

          {/* Usage Bar */}
          <div style={{ marginTop: '1rem' }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '11px',
              color: '#9ca3af',
              marginBottom: '0.5rem'
            }}>
              <span>Usage</span>
              <span>{usagePercentage.toFixed(1)}%</span>
            </div>
            <div style={{
              height: '8px',
              background: 'rgba(255, 255, 255, 0.1)',
              borderRadius: '4px',
              overflow: 'hidden'
            }}>
              <div style={{
                height: '100%',
                width: `${usagePercentage}%`,
                background: usagePercentage > 90 ? '#ef4444' : usagePercentage > 70 ? '#fbbf24' : '#22c55e',
                transition: 'width 0.3s ease'
              }} />
            </div>
          </div>

          {/* Warning if close to limit */}
          {usagePercentage > 90 && (
            <div style={{
              marginTop: '0.75rem',
              padding: '0.5rem',
              background: 'rgba(239, 68, 68, 0.15)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              borderRadius: '4px',
              fontSize: '12px',
              color: '#ef4444'
            }}>
              ⚠️ Warning: Approaching subscription limit. Consider reducing active subscriptions.
            </div>
          )}
        </div>

        {/* Component Subscriptions */}
        <div>
          <h3 style={{
            margin: '0 0 1rem 0',
            fontSize: '14px',
            fontWeight: '600',
            color: '#ffffff'
          }}>
            Component Subscriptions
          </h3>

          {componentSubscriptions.map((component, index) => (
            <div
              key={index}
              style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                borderRadius: '8px',
                padding: '1rem',
                marginBottom: '1rem'
              }}
            >
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '0.75rem'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <div style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    background: component.isActive ? '#22c55e' : '#6b7280'
                  }} />
                  <span style={{
                    fontSize: '13px',
                    fontWeight: '600',
                    color: '#ffffff'
                  }}>
                    {component.name}
                  </span>
                </div>
                <span style={{
                  fontSize: '12px',
                  color: '#9ca3af',
                  background: 'rgba(255, 255, 255, 0.05)',
                  padding: '0.25rem 0.5rem',
                  borderRadius: '4px'
                }}>
                  {component.keysCount.toLocaleString()} keys
                </span>
              </div>

              {/* Sample of keys (show first 5) */}
              <div style={{
                fontSize: '11px',
                color: '#6b7280',
                fontFamily: 'monospace',
                background: 'rgba(0, 0, 0, 0.3)',
                padding: '0.5rem',
                borderRadius: '4px',
                maxHeight: '100px',
                overflow: 'auto'
              }}>
                {component.keys.slice(0, 5).map((key, i) => (
                  <div key={i} style={{ marginBottom: '0.25rem' }}>
                    {key}
                  </div>
                ))}
                {component.keys.length > 5 && (
                  <div style={{ color: '#9ca3af', fontStyle: 'italic' }}>
                    ... and {component.keys.length - 5} more
                  </div>
                )}
              </div>
            </div>
          ))}

          {/* Shared Keys Analysis */}
          {componentSubscriptions.length >= 2 && (
            <div style={{
              background: commonKeys.length > 0
                ? 'rgba(34, 197, 94, 0.1)'
                : 'rgba(168, 85, 247, 0.1)',
              border: commonKeys.length > 0
                ? '1px solid rgba(34, 197, 94, 0.3)'
                : '1px solid rgba(168, 85, 247, 0.3)',
              borderRadius: '8px',
              padding: '1rem',
              marginTop: '1rem'
            }}>
              <h4 style={{
                margin: '0 0 0.5rem 0',
                fontSize: '13px',
                fontWeight: '600',
                color: commonKeys.length > 0 ? '#22c55e' : '#a855f7'
              }}>
                {commonKeys.length > 0 ? '✓ Shared Subscriptions' : 'ℹ Different Subscriptions'}
              </h4>
              <div style={{ fontSize: '12px', color: '#d1d5db' }}>
                {commonKeys.length > 0 ? (
                  <>
                    <div style={{ marginBottom: '0.5rem' }}>
                      Components are sharing {commonKeys.length} common instrument keys.
                      This is efficient and saves subscription quota.
                    </div>
                    <div style={{
                      fontSize: '11px',
                      color: '#9ca3af',
                      fontFamily: 'monospace',
                      background: 'rgba(0, 0, 0, 0.3)',
                      padding: '0.5rem',
                      borderRadius: '4px',
                      maxHeight: '80px',
                      overflow: 'auto'
                    }}>
                      {commonKeys.slice(0, 3).map((key, i) => (
                        <div key={i}>{key}</div>
                      ))}
                      {commonKeys.length > 3 && (
                        <div style={{ fontStyle: 'italic' }}>
                          ... and {commonKeys.length - 3} more shared keys
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  'Components are using different instrument keys (different expiries or strikes).'
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{
          marginTop: '1.5rem',
          paddingTop: '1rem',
          borderTop: '1px solid rgba(255, 255, 255, 0.1)',
          display: 'flex',
          justifyContent: 'flex-end'
        }}>
          <button
            onClick={onClose}
            style={{
              padding: '0.5rem 1rem',
              background: '#3b82f6',
              border: 'none',
              borderRadius: '6px',
              color: '#ffffff',
              fontSize: '13px',
              fontWeight: '500',
              cursor: 'pointer',
              transition: 'all 0.2s'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = '#2563eb';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = '#3b82f6';
            }}
          >
            Close
          </button>
        </div>
      </div>
    </>
  );
}