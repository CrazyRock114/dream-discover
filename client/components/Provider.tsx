import React, { useEffect, type ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { WebOnlyColorSchemeUpdater } from './ColorSchemeUpdater';
import { WebOnlyPrettyScrollbar } from './PrettyScrollbar';
import { ToastProvider, useToast } from './Toast';

function SessionExpiredBridge() {
  const { sessionExpiredNotice, clearSessionExpiredNotice } = useAuth();
  const { showToast } = useToast();

  useEffect(() => {
    if (sessionExpiredNotice) {
      showToast(sessionExpiredNotice, 'info', 4000);
      clearSessionExpiredNotice();
    }
  }, [sessionExpiredNotice, clearSessionExpiredNotice, showToast]);

  return null;
}

function Provider({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider>
      <WebOnlyColorSchemeUpdater>
        <WebOnlyPrettyScrollbar>
          <ToastProvider>
            <AuthProvider>
              <SessionExpiredBridge />
              <GestureHandlerRootView style={{ flex: 1 }}>
                {children}
              </GestureHandlerRootView>
            </AuthProvider>
          </ToastProvider>
        </WebOnlyPrettyScrollbar>
      </WebOnlyColorSchemeUpdater>
    </SafeAreaProvider>
  );
}

export { Provider };
