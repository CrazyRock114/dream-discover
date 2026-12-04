import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AUTH_TOKEN_STORAGE_KEY,
  LEGACY_AUTH_TOKEN_KEY,
  ApiError,
  fetchMe,
  getStoredAuthToken,
  logoutApi,
  onSessionExpired,
  sendAuthCode,
  setMemoryAuthToken,
  verifyAuthCode,
  type AuthUser,
} from '@/utils/api';
import { secureStorage, invalidateDreamsCache } from '@/utils/storage';
import { sanitizeErrorMessage } from '@/constants/dream';

const AUTH_USER_KEY = '@dreamdiscover:auth_user';

export type User = AuthUser;

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  sessionExpiredNotice: string | null;
  clearSessionExpiredNotice: () => void;
  sendCode: (email: string) => Promise<{
    success: boolean;
    cooldown?: number;
    expiresIn?: number;
    error?: string;
  }>;
  verifyCode: (
    email: string,
    code: string
  ) => Promise<{
    success: boolean;
    migratedCount?: number;
    error?: string;
  }>;
  logout: () => Promise<void>;
  getToken: () => Promise<string | null>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string | null>(null);

  const clearLocalAuth = useCallback(async () => {
    setMemoryAuthToken(null);
    await Promise.all([
      secureStorage.deleteItem(AUTH_TOKEN_STORAGE_KEY),
      AsyncStorage.multiRemove([LEGACY_AUTH_TOKEN_KEY, AUTH_USER_KEY]).catch(() => undefined),
    ]);
    await invalidateDreamsCache();
    setUser(null);
  }, []);

  // 启动时恢复登录态并调用 /api/v1/auth/me 校验有效性
  useEffect(() => {
    let active = true;

    const loadAuth = async () => {
      try {
        const [token, userJson] = await Promise.all([
          getStoredAuthToken(),
          AsyncStorage.getItem(AUTH_USER_KEY),
        ]);

        if (!token) {
          if (active) setUser(null);
          return;
        }

        if (userJson && active) {
          try {
            const parsed = JSON.parse(userJson) as User;
            if (parsed?.id) setUser(parsed);
          } catch {
            // ignore corrupted user json
          }
        }

        try {
          const { user: verifiedUser } = await fetchMe();
          if (active && verifiedUser.id) {
            await AsyncStorage.setItem(AUTH_USER_KEY, JSON.stringify(verifiedUser));
            setUser(verifiedUser);
          }
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            await clearLocalAuth();
          }
        }
      } catch {
        // ignore storage errors
      } finally {
        if (active) setIsLoading(false);
      }
    };

    loadAuth();
    return () => {
      active = false;
    };
  }, [clearLocalAuth]);

  // 订阅全局 401 SESSION_EXPIRED，自动清理登录态并提示
  useEffect(() => {
    return onSessionExpired((msg) => {
      clearLocalAuth().then(() => {
        setSessionExpiredNotice(msg || '登录已过期，请重新登录');
      });
    });
  }, [clearLocalAuth]);

  const clearSessionExpiredNotice = useCallback(() => {
    setSessionExpiredNotice(null);
  }, []);

  const sendCode = useCallback(async (email: string) => {
    try {
      const result = await sendAuthCode(email);
      return {
        success: true,
        cooldown: result.cooldown,
        expiresIn: result.expires_in,
      };
    } catch (err) {
      return {
        success: false,
        error: sanitizeErrorMessage(err, '验证码发送失败，请稍后重试'),
      };
    }
  }, []);

  const verifyCode = useCallback(async (email: string, code: string) => {
    try {
      const result = await verifyAuthCode(email, code);
      setMemoryAuthToken(result.token);
      await Promise.all([
        secureStorage.setItem(AUTH_TOKEN_STORAGE_KEY, result.token),
        AsyncStorage.setItem(AUTH_USER_KEY, JSON.stringify(result.user)),
      ]);
      // 先失效首页缓存再切换登录态，避免迁移后读到旧游客缓存
      await invalidateDreamsCache();
      setSessionExpiredNotice(null);
      setUser(result.user);
      return {
        success: true,
        migratedCount: result.migrated_count,
      };
    } catch (err) {
      return {
        success: false,
        error: sanitizeErrorMessage(err, '验证码错误或已过期'),
      };
    }
  }, []);

  const logout = useCallback(async () => {
    await logoutApi();
    await clearLocalAuth();
  }, [clearLocalAuth]);

  const getToken = useCallback(async (): Promise<string | null> => {
    return getStoredAuthToken();
  }, []);

  const value = useMemo<AuthContextType>(
    () => ({
      user,
      isAuthenticated: Boolean(user),
      isLoading,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      sendCode,
      verifyCode,
      logout,
      getToken,
    }),
    [
      user,
      isLoading,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      sendCode,
      verifyCode,
      logout,
      getToken,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
