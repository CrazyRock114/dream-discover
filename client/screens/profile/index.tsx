import React, { useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  ScrollView,
  Platform,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import { Screen } from '@/components/Screen';
import { PageContainer } from '@/components/PageContainer';
import { ConfirmModal } from '@/components/ConfirmModal';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/contexts/AuthContext';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import {
  exportDreams,
  fetchDreamStats,
  fetchInterpreters,
  getCachedInterpreters,
  type DreamStats,
} from '@/utils/api';
import { exportTextFile } from '@/utils/clipboard';
import {
  INTERPRETER_ICONS,
  createElevationShadow,
  getInterpreterAvatar,
  sanitizeErrorMessage,
  type InterpreterMeta,
} from '@/constants/dream';

const EMAIL_REGEX = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

export default function ProfileScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const { user, isAuthenticated, isLoading, sendCode, verifyCode, logout } = useAuth();

  const [interpreters, setInterpreters] = useState<InterpreterMeta[]>(getCachedInterpreters);
  const [stats, setStats] = useState<DreamStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [exportingFormat, setExportingFormat] = useState<'none' | 'markdown' | 'json'>('none');

  // OTP 登录表单状态
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'input-email' | 'input-code'>('input-email');
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    fetchInterpreters().then(setInterpreters).catch(() => undefined);
  }, []);

  // 验证码重发倒计时
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const loadStats = useCallback(async () => {
    setLoadingStats(true);
    try {
      const data = await fetchDreamStats();
      setStats(data);
    } catch {
      // 离线/无库降级时保持已有或静默空态
    } finally {
      setLoadingStats(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadStats();
    }, [loadStats])
  );

  // 登录态变化时刷新统计
  useEffect(() => {
    if (!isLoading) {
      loadStats();
    }
  }, [isAuthenticated, isLoading, loadStats]);

  const handleSendCode = useCallback(async () => {
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(cleanEmail)) {
      setFormError('请输入格式正确的邮箱地址（如 name@example.com）');
      return;
    }
    setFormError(null);
    setSending(true);
    const result = await sendCode(cleanEmail);
    setSending(false);

    if (result.success) {
      setEmail(cleanEmail);
      setStep('input-code');
      setCooldown(result.cooldown || 60);
      showToast('6 位验证码已发送至邮箱，10 分钟内有效', 'success');
    } else {
      setFormError(result.error || '发送失败，请稍后重试');
    }
  }, [email, sendCode, showToast]);

  const handleResendCode = useCallback(async () => {
    if (cooldown > 0 || sending) return;
    setFormError(null);
    setSending(true);
    const result = await sendCode(email.trim().toLowerCase());
    setSending(false);
    if (result.success) {
      setCooldown(result.cooldown || 60);
      showToast('已重新发送验证码，请查收邮箱', 'success');
    } else {
      setFormError(result.error || '重新发送失败，请稍后重试');
    }
  }, [cooldown, sending, email, sendCode, showToast]);

  const handleVerify = useCallback(
    async (explicitCode?: string) => {
      const cleanCode = (explicitCode ?? code).replace(/\D/g, '').trim();
      if (cleanCode.length !== 6) {
        setFormError('请输入完整的 6 位数字验证码');
        return;
      }
      setFormError(null);
      setVerifying(true);
      const result = await verifyCode(email.trim().toLowerCase(), cleanCode);
      setVerifying(false);

      if (result.success) {
        setStep('input-email');
        setCode('');
        setCooldown(0);
        const migrated = result.migratedCount || 0;
        showToast(
          migrated > 0 ? `登录成功，已自动同步 ${migrated} 条本机梦境` : '登录成功，已开启跨设备云同步',
          'success'
        );
      } else {
        setFormError(result.error || '验证码错误或已过期');
      }
    },
    [code, email, verifyCode, showToast]
  );

  const handleCodeChange = useCallback(
    (raw: string) => {
      const digitsOnly = raw.replace(/\D/g, '').slice(0, 6);
      setCode(digitsOnly);
      setFormError(null);
      if (digitsOnly.length === 6 && !verifying) {
        handleVerify(digitsOnly);
      }
    },
    [verifying, handleVerify]
  );

  const handleConfirmLogout = useCallback(async () => {
    setLoggingOut(true);
    try {
      await logout();
      setStep('input-email');
      setCode('');
      setCooldown(0);
      setFormError(null);
      setShowLogoutConfirm(false);
      showToast('已安全退出登录', 'info');
    } finally {
      setLoggingOut(false);
    }
  }, [logout, showToast]);

  const handleExport = useCallback(
    async (format: 'markdown' | 'json') => {
      setExportingFormat(format);
      try {
        const payload = await exportDreams(format);
        const res = await exportTextFile(payload.content, payload.filename, payload.mimeType);
        if (res.ok) {
          showToast(
            res.method === 'download'
              ? `已导出 ${payload.filename}`
              : '已调起系统分享导出文件',
            'success'
          );
        } else {
          showToast('导出失败，请重试', 'error');
        }
      } catch (err) {
        showToast(sanitizeErrorMessage(err, '导出梦境日记失败，请稍后重试'), 'error');
      } finally {
        setExportingFormat('none');
      }
    },
    [showToast]
  );

  const headerTopPad = Platform.OS === 'web' ? 18 : Math.max(insets.top + 10, 18);

  const totalMoodCount = stats
    ? stats.mood_distribution.good +
      stats.mood_distribution.nightmare +
      stats.mood_distribution.neutral
    : 0;

  if (isLoading) {
    return (
      <Screen safeAreaEdges={['left', 'right']} backgroundColor="#0A0D1F">
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <ActivityIndicator size="large" color="#C4B5FD" />
        </View>
      </Screen>
    );
  }

  return (
    <Screen safeAreaEdges={['left', 'right']} backgroundColor="#0A0D1F">
      {/* Header */}
      <LinearGradient
        colors={['#151B3E', '#0E122C', '#0A0D1F']}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.4, y: 1 }}
        style={{ paddingTop: headerTopPad, paddingBottom: 14, paddingHorizontal: 18 }}
      >
        <PageContainer maxWidth={720}>
          <Text style={{ color: '#F1EFFA', fontSize: 22, fontWeight: '800' }}>我的</Text>
          <Text style={{ color: '#9895B8', fontSize: 12.5, marginTop: 2 }}>
            潜意识足迹、账号云同步与解梦师图鉴
          </Text>
        </PageContainer>
      </LinearGradient>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 6, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <PageContainer maxWidth={720}>
          {/* 1. 梦境潜意识洞察面板 */}
          <View
            style={[
              {
                backgroundColor: '#141935',
                borderRadius: 24,
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.18)',
                padding: 18,
                marginBottom: 16,
              },
              createElevationShadow('rgba(10, 13, 31, 0.45)', 6, 18, 4),
            ]}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 14,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <FontAwesome6 name="chart-simple" size={14} color="#C4B5FD" />
                <Text style={{ color: '#F1EFFA', fontSize: 15.5, fontWeight: '700' }}>
                  梦境潜意识洞察
                </Text>
              </View>
              {loadingStats ? <ActivityIndicator size="small" color="#9895B8" /> : null}
            </View>

            {/* 3 KPI Tiles */}
            <View style={{ flexDirection: 'row', gap: 10, marginBottom: 14 }}>
              <View
                style={{
                  flex: 1,
                  backgroundColor: '#1B2145',
                  borderRadius: 16,
                  padding: 12,
                  alignItems: 'center',
                }}
              >
                <Text style={{ color: '#C4B5FD', fontSize: 22, fontWeight: '800' }}>
                  {stats?.total_dreams ?? 0}
                </Text>
                <Text style={{ color: '#9895B8', fontSize: 11.5, marginTop: 3 }}>累计梦境</Text>
              </View>
              <View
                style={{
                  flex: 1,
                  backgroundColor: '#1B2145',
                  borderRadius: 16,
                  padding: 12,
                  alignItems: 'center',
                }}
              >
                <Text style={{ color: '#7DD3FC', fontSize: 22, fontWeight: '800' }}>
                  {stats?.this_month_dreams ?? 0}
                </Text>
                <Text style={{ color: '#9895B8', fontSize: 11.5, marginTop: 3 }}>本月记录</Text>
              </View>
              <View
                style={{
                  flex: 1,
                  backgroundColor: '#1B2145',
                  borderRadius: 16,
                  padding: 12,
                  alignItems: 'center',
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <FontAwesome6 name="fire" size={14} color="#F59E0B" />
                  <Text style={{ color: '#FCD34D', fontSize: 22, fontWeight: '800' }}>
                    {stats?.streak_days ?? 0}
                  </Text>
                </View>
                <Text style={{ color: '#9895B8', fontSize: 11.5, marginTop: 3 }}>连续天数</Text>
              </View>
            </View>

            {/* Mood Distribution Bar */}
            {totalMoodCount > 0 && stats ? (
              <View style={{ marginBottom: 14 }}>
                <Text style={{ color: '#B4B0CF', fontSize: 12, fontWeight: '600', marginBottom: 8 }}>
                  情绪光谱分布
                </Text>
                <View
                  style={{
                    height: 10,
                    borderRadius: 5,
                    overflow: 'hidden',
                    flexDirection: 'row',
                    backgroundColor: '#1B2145',
                    marginBottom: 8,
                  }}
                >
                  {stats.mood_distribution.good > 0 ? (
                    <View
                      style={{
                        flex: stats.mood_distribution.good,
                        backgroundColor: '#A78BFA',
                      }}
                    />
                  ) : null}
                  {stats.mood_distribution.nightmare > 0 ? (
                    <View
                      style={{
                        flex: stats.mood_distribution.nightmare,
                        backgroundColor: '#F87171',
                      }}
                    />
                  ) : null}
                  {stats.mood_distribution.neutral > 0 ? (
                    <View
                      style={{
                        flex: stats.mood_distribution.neutral,
                        backgroundColor: '#94A3B8',
                      }}
                    />
                  ) : null}
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ color: '#C4B5FD', fontSize: 11.5 }}>
                    {`好梦 ${stats.mood_distribution.good}`}
                  </Text>
                  <Text style={{ color: '#FCA5A5', fontSize: 11.5 }}>
                    {`噩梦 ${stats.mood_distribution.nightmare}`}
                  </Text>
                  <Text style={{ color: '#CBD5E1', fontSize: 11.5 }}>
                    {`中性 ${stats.mood_distribution.neutral}`}
                  </Text>
                </View>
              </View>
            ) : null}

            {/* Top 5 Tags */}
            {stats && stats.top_tags.length > 0 ? (
              <View style={{ marginBottom: 14 }}>
                <Text style={{ color: '#B4B0CF', fontSize: 12, fontWeight: '600', marginBottom: 8 }}>
                  高频梦境意象
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
                  {stats.top_tags.slice(0, 5).map((item) => (
                    <View
                      key={item.tag}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 999,
                        backgroundColor: 'rgba(167, 139, 250, 0.14)',
                        borderWidth: 1,
                        borderColor: 'rgba(196, 181, 253, 0.25)',
                      }}
                    >
                      <Text style={{ color: '#DDD6FE', fontSize: 12, fontWeight: '500' }}>
                        {`${item.tag} · ${item.count}`}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* One-Click Diary Export */}
            <View
              style={{
                paddingTop: 12,
                borderTopWidth: 1,
                borderTopColor: 'rgba(196, 181, 253, 0.12)',
                flexDirection: 'row',
                gap: 10,
              }}
            >
              <TouchableOpacity
                onPress={() => handleExport('markdown')}
                disabled={exportingFormat !== 'none'}
                accessibilityRole="button"
                accessibilityLabel="导出 Markdown 格式梦境日记"
                style={{
                  flex: 1,
                  minHeight: 42,
                  borderRadius: 12,
                  backgroundColor: '#1B2145',
                  borderWidth: 1,
                  borderColor: 'rgba(196, 181, 253, 0.2)',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                {exportingFormat === 'markdown' ? (
                  <ActivityIndicator size="small" color="#C4B5FD" />
                ) : (
                  <>
                    <FontAwesome6 name="file-lines" size={12} color="#C4B5FD" />
                    <Text style={{ color: '#E2DFF2', fontSize: 12.5, fontWeight: '600' }}>
                      导出 Markdown
                    </Text>
                  </>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                onPress={() => handleExport('json')}
                disabled={exportingFormat !== 'none'}
                accessibilityRole="button"
                accessibilityLabel="导出 JSON 备份"
                style={{
                  flex: 1,
                  minHeight: 42,
                  borderRadius: 12,
                  backgroundColor: '#1B2145',
                  borderWidth: 1,
                  borderColor: 'rgba(196, 181, 253, 0.2)',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                {exportingFormat === 'json' ? (
                  <ActivityIndicator size="small" color="#7DD3FC" />
                ) : (
                  <>
                    <FontAwesome6 name="file-code" size={12} color="#7DD3FC" />
                    <Text style={{ color: '#E2DFF2', fontSize: 12.5, fontWeight: '600' }}>
                      导出 JSON
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>

          {/* 2. User Account & Email OTP Section */}
          <View
            style={[
              {
                backgroundColor: '#141935',
                borderRadius: 24,
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.18)',
                padding: 18,
                marginBottom: 20,
              },
              createElevationShadow('rgba(10, 13, 31, 0.45)', 6, 18, 4),
            ]}
          >
            {isAuthenticated && user ? (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 }}>
                  <View
                    style={{
                      width: 52,
                      height: 52,
                      borderRadius: 26,
                      backgroundColor: 'rgba(124, 58, 237, 0.24)',
                      borderWidth: 1,
                      borderColor: 'rgba(196, 181, 253, 0.4)',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <FontAwesome6 name="user" size={20} color="#DDD6FE" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Text style={{ color: '#F1EFFA', fontSize: 16, fontWeight: '700' }}>已登录</Text>
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 2,
                          borderRadius: 999,
                          backgroundColor: 'rgba(52, 211, 153, 0.16)',
                        }}
                      >
                        <Text style={{ color: '#6EE7B7', fontSize: 11, fontWeight: '600' }}>
                          云同步中
                        </Text>
                      </View>
                    </View>
                    <Text style={{ color: '#B4B0CF', fontSize: 13, marginTop: 3 }}>{user.email}</Text>
                  </View>
                </View>

                <TouchableOpacity
                  onPress={() => setShowLogoutConfirm(true)}
                  accessibilityRole="button"
                  accessibilityLabel="退出登录"
                  style={{
                    minHeight: 46,
                    borderRadius: 14,
                    backgroundColor: 'rgba(248, 113, 113, 0.12)',
                    borderWidth: 1,
                    borderColor: 'rgba(248, 113, 113, 0.35)',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                  }}
                >
                  <FontAwesome6 name="arrow-right-from-bracket" size={14} color="#FCA5A5" />
                  <Text style={{ color: '#FCA5A5', fontSize: 14, fontWeight: '600' }}>退出登录</Text>
                </TouchableOpacity>
              </>
            ) : step === 'input-code' ? (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 14 }}>
                  <View
                    style={{
                      width: 50,
                      height: 50,
                      borderRadius: 25,
                      backgroundColor: 'rgba(124, 58, 237, 0.22)',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <FontAwesome6 name="envelope" size={20} color="#C4B5FD" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: '#F1EFFA', fontSize: 16, fontWeight: '700' }}>输入 6 位验证码</Text>
                    <Text style={{ color: '#9895B8', fontSize: 12.5, marginTop: 2 }}>
                      {`已发送至 ${email}`}
                    </Text>
                  </View>
                </View>

                <TextInput
                  value={code}
                  onChangeText={handleCodeChange}
                  placeholder="输入 6 位数字"
                  placeholderTextColor="#9895B8"
                  keyboardType="number-pad"
                  textContentType="oneTimeCode"
                  autoComplete="one-time-code"
                  maxLength={6}
                  accessibilityLabel="6 位邮箱验证码输入框"
                  style={{
                    backgroundColor: '#1B2145',
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: formError
                      ? 'rgba(248, 113, 113, 0.6)'
                      : 'rgba(196, 181, 253, 0.25)',
                    paddingHorizontal: 16,
                    paddingVertical: 13,
                    color: '#FFFFFF',
                    fontSize: 20,
                    fontWeight: '700',
                    textAlign: 'center',
                    letterSpacing: 10,
                    marginBottom: 10,
                  }}
                />

                {formError ? (
                  <Text style={{ color: '#FCA5A5', fontSize: 12.5, marginBottom: 10 }}>
                    {formError}
                  </Text>
                ) : null}

                <TouchableOpacity
                  onPress={() => handleVerify()}
                  disabled={verifying || code.length !== 6}
                  accessibilityRole="button"
                  accessibilityLabel="验证并登录"
                  style={{
                    minHeight: 48,
                    borderRadius: 14,
                    backgroundColor:
                      code.length === 6 && !verifying ? '#7C3AED' : 'rgba(124, 58, 237, 0.36)',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    marginBottom: 12,
                  }}
                >
                  {verifying ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <FontAwesome6 name="check" size={14} color="#FFFFFF" />
                      <Text style={{ color: '#FFFFFF', fontSize: 14.5, fontWeight: '600' }}>
                        验证并登录
                      </Text>
                    </>
                  )}
                </TouchableOpacity>

                <View
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <TouchableOpacity
                    onPress={() => {
                      setStep('input-email');
                      setCode('');
                      setFormError(null);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="更换邮箱地址"
                    hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
                  >
                    <FontAwesome6 name="arrow-left" size={11} color="#C4B5FD" />
                    <Text style={{ color: '#C4B5FD', fontSize: 13, fontWeight: '500' }}>更换邮箱</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={handleResendCode}
                    disabled={cooldown > 0 || sending}
                    accessibilityRole="button"
                    accessibilityLabel={cooldown > 0 ? `${cooldown} 秒后可重新发送` : '重新发送验证码'}
                    hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                  >
                    <Text
                      style={{
                        color: cooldown > 0 ? '#9895B8' : '#7DD3FC',
                        fontSize: 13,
                        fontWeight: '600',
                      }}
                    >
                      {sending
                        ? '正在发送...'
                        : cooldown > 0
                          ? `重新发送 (${cooldown}s)`
                          : '重新发送验证码'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 12 }}>
                  <View
                    style={{
                      width: 50,
                      height: 50,
                      borderRadius: 25,
                      backgroundColor: '#1B2145',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <FontAwesome6 name="user-slash" size={20} color="#9895B8" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: '#F1EFFA', fontSize: 16, fontWeight: '700' }}>游客模式</Text>
                    <Text style={{ color: '#9895B8', fontSize: 12.5, marginTop: 2, lineHeight: 18 }}>
                      当前梦境保存在本设备；邮箱登录后自动迁移合并并跨设备同步
                    </Text>
                  </View>
                </View>

                <Text style={{ color: '#B4B0CF', fontSize: 12.5, fontWeight: '600', marginBottom: 6 }}>
                  邮箱地址
                </Text>
                <TextInput
                  value={email}
                  onChangeText={(text) => {
                    setEmail(text);
                    if (formError) setFormError(null);
                  }}
                  onSubmitEditing={handleSendCode}
                  placeholder="your@email.com"
                  placeholderTextColor="#9895B8"
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoComplete="email"
                  returnKeyType="send"
                  accessibilityLabel="登录邮箱输入框"
                  style={{
                    backgroundColor: '#1B2145',
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: formError
                      ? 'rgba(248, 113, 113, 0.6)'
                      : 'rgba(196, 181, 253, 0.2)',
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    color: '#F1EFFA',
                    fontSize: 14,
                    marginBottom: 10,
                  }}
                />

                {formError ? (
                  <Text style={{ color: '#FCA5A5', fontSize: 12.5, marginBottom: 10 }}>
                    {formError}
                  </Text>
                ) : null}

                <TouchableOpacity
                  onPress={handleSendCode}
                  disabled={sending}
                  accessibilityRole="button"
                  accessibilityLabel="发送邮箱验证码"
                  style={{
                    minHeight: 48,
                    borderRadius: 14,
                    backgroundColor: sending ? 'rgba(124, 58, 237, 0.5)' : '#7C3AED',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                  }}
                >
                  {sending ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <FontAwesome6 name="paper-plane" size={14} color="#FFFFFF" />
                      <Text style={{ color: '#FFFFFF', fontSize: 14.5, fontWeight: '600' }}>
                        发送 6 位验证码
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
                <Text
                  style={{
                    color: '#9895B8',
                    fontSize: 12,
                    marginTop: 10,
                    textAlign: 'center',
                    lineHeight: 18,
                  }}
                >
                  免密码登录，登录成功后自动合并你当前设备的匿名梦境记录。
                </Text>
              </>
            )}
          </View>

          {/* 3. 4 Interpreters Gallery */}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 12,
            }}
          >
            <Text style={{ color: '#F1EFFA', fontSize: 17, fontWeight: '700' }}>
              解梦师图鉴（4 位）
            </Text>
            <Text style={{ color: '#9895B8', fontSize: 12 }}>点击即可去录梦对话</Text>
          </View>

          {interpreters.map((interp) => (
            <TouchableOpacity
              key={interp.id}
              onPress={() => router.navigate('/record')}
              activeOpacity={0.86}
              accessibilityRole="button"
              accessibilityLabel={`了解解梦师 ${interp.name} 并前往录梦`}
              style={[
                {
                  backgroundColor: '#141935',
                  borderRadius: 22,
                  borderWidth: 1,
                  borderColor: 'rgba(196, 181, 253, 0.16)',
                  padding: 16,
                  marginBottom: 12,
                },
                createElevationShadow('rgba(10, 13, 31, 0.35)', 4, 14, 3),
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                <Image
                  source={getInterpreterAvatar(interp.id)}
                  style={{
                    width: 54,
                    height: 54,
                    borderRadius: 27,
                    borderWidth: 1.5,
                    borderColor: `${interp.accent_color}66`,
                  }}
                  contentFit="cover"
                />
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                    <Text style={{ color: '#F1EFFA', fontSize: 16, fontWeight: '700' }}>
                      {interp.name}
                    </Text>
                    <Text style={{ color: '#9895B8', fontSize: 11.5 }}>{interp.english_name}</Text>
                  </View>
                  <Text style={{ color: '#B4B0CF', fontSize: 12.5, marginTop: 2 }}>
                    {interp.title}
                  </Text>
                </View>
                <View
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 11,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: `${interp.accent_color}1F`,
                  }}
                >
                  <FontAwesome6
                    name={INTERPRETER_ICONS[interp.id]}
                    size={14}
                    color={interp.accent_color}
                  />
                </View>
              </View>
              <Text
                style={{
                  color: interp.accent_color,
                  fontSize: 13,
                  fontStyle: 'italic',
                  marginTop: 10,
                }}
              >
                {`「${interp.tagline}」`}
              </Text>
            </TouchableOpacity>
          ))}

          {/* 4. About & Safety Disclaimer */}
          <View
            style={{
              backgroundColor: '#141935',
              borderRadius: 22,
              borderWidth: 1,
              borderColor: 'rgba(196, 181, 253, 0.16)',
              padding: 18,
              marginTop: 6,
            }}
          >
            <Text style={{ color: '#F1EFFA', fontSize: 15.5, fontWeight: '700', marginBottom: 8 }}>
              关于梦境录
            </Text>
            <Text style={{ color: '#B4B0CF', fontSize: 13.5, lineHeight: 22 }}>
              梦境录为你提供静谧的夜间梦境归档与多视角解梦对话。弗洛伊德、周公、荣格与林汐四位解梦师分别从精神分析、传统易学、分析心理学与现代睡眠情绪视角，陪你读懂夜晚留下的潜意识信号。
            </Text>
            <View
              style={{
                marginTop: 14,
                paddingTop: 12,
                borderTopWidth: 1,
                borderTopColor: 'rgba(196, 181, 253, 0.12)',
              }}
            >
              <Text style={{ color: '#9895B8', fontSize: 12, lineHeight: 19 }}>
                解梦师人设基于公开理论体系提炼，非真实人物对话。{'\n'}
                梦境解读仅供自我探索参考，不构成专业医疗或心理诊疗建议。
              </Text>
            </View>
          </View>
        </PageContainer>
      </ScrollView>

      <ConfirmModal
        visible={showLogoutConfirm}
        title="退出登录"
        message="退出后将切换回本机游客模式，云端梦境会在下次登录同一邮箱时继续保留，确定退出吗？"
        confirmLabel="退出登录"
        cancelLabel="取消"
        destructive
        loading={loggingOut}
        onConfirm={handleConfirmLogout}
        onCancel={() => setShowLogoutConfirm(false)}
      />
    </Screen>
  );
}
