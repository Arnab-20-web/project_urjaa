import { createSlice, PayloadAction } from '@reduxjs/toolkit';

// Subscription record for each instrument key
interface SubscriptionRecord {
  refCount: number;
  subscriberIds: string[];
}

// State structure
interface SubscriptionState {
  subscribedKeys: Record<string, SubscriptionRecord>;
}

const initialState: SubscriptionState = {
  subscribedKeys: {},
};

const subscriptionSlice = createSlice({
  name: 'subscription',
  initialState,
  reducers: {
    // Subscribe to instrument keys for a specific component
    subscribe: (state, action: PayloadAction<{ componentId: string; instrumentKeys: string[] }>) => {
      const { componentId, instrumentKeys } = action.payload;

      instrumentKeys.forEach((key) => {
        if (!state.subscribedKeys[key]) {
          // First subscription to this key
          state.subscribedKeys[key] = {
            refCount: 1,
            subscriberIds: [componentId],
          };
        } else {
          // Key already exists, check if this component is already subscribed
          if (!state.subscribedKeys[key].subscriberIds.includes(componentId)) {
            state.subscribedKeys[key].refCount += 1;
            state.subscribedKeys[key].subscriberIds.push(componentId);
          }
        }
      });
    },

    // Unsubscribe from instrument keys for a specific component
    unsubscribe: (state, action: PayloadAction<{ componentId: string; instrumentKeys: string[] }>) => {
      const { componentId, instrumentKeys } = action.payload;

      instrumentKeys.forEach((key) => {
        const record = state.subscribedKeys[key];
        if (record) {
          // Remove component ID from subscribers
          const index = record.subscriberIds.indexOf(componentId);
          if (index !== -1) {
            record.subscriberIds.splice(index, 1);
            record.refCount -= 1;

            // If no more subscribers, remove the key entirely
            if (record.refCount <= 0) {
              delete state.subscribedKeys[key];
            }
          }
        }
      });
    },

    // Clear all subscriptions (useful for cleanup)
    clearAllSubscriptions: (state) => {
      state.subscribedKeys = {};
    },
  },
});

// Export actions
export const { subscribe, unsubscribe, clearAllSubscriptions } = subscriptionSlice.actions;

// Selectors
export const selectSubscribedKeys = (state: { subscription: SubscriptionState }) =>
  state.subscription.subscribedKeys;

export const selectNewKeys = (state: { subscription: SubscriptionState }, instrumentKeys: string[]): string[] => {
  return instrumentKeys.filter((key) => !state.subscription.subscribedKeys[key]);
};

export const selectKeysToUnsubscribe = (
  state: { subscription: SubscriptionState },
  componentId: string,
  instrumentKeys: string[]
): string[] => {
  return instrumentKeys.filter((key) => {
    const record = state.subscription.subscribedKeys[key];
    // Unsubscribe if this is the only component using this key
    return record && record.subscriberIds.includes(componentId) && record.refCount === 1;
  });
};

export const selectIsKeySubscribed = (state: { subscription: SubscriptionState }, key: string): boolean => {
  return !!state.subscription.subscribedKeys[key];
};

export const selectKeyRefCount = (state: { subscription: SubscriptionState }, key: string): number => {
  return state.subscription.subscribedKeys[key]?.refCount || 0;
};

// Export reducer
export default subscriptionSlice.reducer;
