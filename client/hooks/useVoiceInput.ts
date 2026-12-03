import { useState, useRef, useCallback, useEffect } from 'react';
import { Platform } from 'react-native';
import { Audio } from 'expo-av';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { transcribeAudioDirect } from '@/utils/api';
import { sanitizeErrorMessage } from '@/constants/dream';

type VoiceState = 'idle' | 'recording' | 'transcribing';

const KEEP_AWAKE_TAG = 'dream-voice-recording';

/**
 * 可复用的跨端语音录入 Hook（录音 -> ASR 转文字）
 * - 卸载时自动停止录音并清理定时器与硬件占用
 * - 仅在 Native 录音期间按需启用 KeepAwake，彻底杜绝 Web Wake Lock 权限崩溃
 * - Web 端自动检查 mediaDevices 可用性并交由 createFormDataFile 按 Blob.type 推断真实 MIME
 */
export function useVoiceInput() {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [recordingDuration, setRecordingDuration] = useState(0);
  const recordingRef = useRef<Audio.Recording | null>(null);
  const durationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);

  const releaseWakeLock = useCallback(() => {
    if (Platform.OS !== 'web') {
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
    }
  }, []);

  const clearTimer = useCallback(() => {
    if (durationTimerRef.current) {
      clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
      releaseWakeLock();
      if (recordingRef.current) {
        const rec = recordingRef.current;
        recordingRef.current = null;
        rec.stopAndUnloadAsync().catch(() => undefined);
      }
    };
  }, [clearTimer, releaseWakeLock]);

  const startRecording = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    if (recordingRef.current) {
      return { success: true };
    }

    if (Platform.OS === 'web') {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        return {
          success: false,
          error: '当前浏览器环境不支持麦克风录音，请使用 HTTPS 访问或手动输入',
        };
      }
    }

    try {
      const { status } = await Audio.requestPermissionsAsync();
      if (status !== 'granted') {
        return { success: false, error: '未获得麦克风权限，请在系统或浏览器设置中允许访问' };
      }

      if (Platform.OS !== 'web') {
        await Audio.setAudioModeAsync({
          allowsRecordingIOS: true,
          playsInSilentModeIOS: true,
          staysActiveInBackground: false,
        });
        activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
      }

      const { recording } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.LOW_QUALITY
      );

      if (!mountedRef.current) {
        recording.stopAndUnloadAsync().catch(() => undefined);
        releaseWakeLock();
        return { success: false };
      }

      recordingRef.current = recording;
      setVoiceState('recording');
      setRecordingDuration(0);

      clearTimer();
      durationTimerRef.current = setInterval(() => {
        if (mountedRef.current) {
          setRecordingDuration((prev) => prev + 1);
        }
      }, 1000);

      return { success: true };
    } catch (err) {
      releaseWakeLock();
      const raw = err instanceof Error ? err.message : '';
      if (/NotAllowedError|PermissionDenied|denied/i.test(raw)) {
        return { success: false, error: '麦克风权限被拒绝，请允许后重试' };
      }
      if (/NotFoundError|device/i.test(raw)) {
        return { success: false, error: '未检测到可用麦克风设备' };
      }
      return {
        success: false,
        error: sanitizeErrorMessage(err, '录音启动失败，请重试或手动输入'),
      };
    }
  }, [clearTimer, releaseWakeLock]);

  const stopRecording = useCallback(async (): Promise<{
    success: boolean;
    text: string;
    error?: string;
  }> => {
    clearTimer();
    releaseWakeLock();

    const activeRecording = recordingRef.current;
    recordingRef.current = null;

    if (!activeRecording) {
      if (mountedRef.current) {
        setVoiceState('idle');
        setRecordingDuration(0);
      }
      return { success: false, text: '', error: '没有正在进行的录音' };
    }

    try {
      await activeRecording.stopAndUnloadAsync();
      const uri = activeRecording.getURI();

      if (!uri) {
        if (mountedRef.current) {
          setVoiceState('idle');
          setRecordingDuration(0);
        }
        return { success: false, text: '', error: '录音文件获取失败，请重新录制' };
      }

      if (mountedRef.current) {
        setVoiceState('transcribing');
      }

      // Web 端传入空字符串以便 createFormDataFile 依据真实 blob.type 推断（webm/mp4）
      const defaultMime = Platform.OS === 'web' ? '' : 'audio/m4a';
      const asrResult = await transcribeAudioDirect(uri, defaultMime);

      if (mountedRef.current) {
        setVoiceState('idle');
        setRecordingDuration(0);
      }

      const trimmed = asrResult.text?.trim() || '';
      if (!trimmed) {
        return { success: false, text: '', error: '未识别到有效语音内容，请靠近麦克风重试' };
      }

      return { success: true, text: trimmed };
    } catch (err) {
      if (mountedRef.current) {
        setVoiceState('idle');
        setRecordingDuration(0);
      }
      return {
        success: false,
        text: '',
        error: sanitizeErrorMessage(err, '语音转写失败，请重试或手动输入'),
      };
    }
  }, [clearTimer, releaseWakeLock]);

  const cancelRecording = useCallback(async () => {
    clearTimer();
    releaseWakeLock();

    const activeRecording = recordingRef.current;
    recordingRef.current = null;

    if (activeRecording) {
      try {
        await activeRecording.stopAndUnloadAsync();
      } catch {
        // ignore unload errors
      }
    }

    if (mountedRef.current) {
      setVoiceState('idle');
      setRecordingDuration(0);
    }
  }, [clearTimer, releaseWakeLock]);

  return {
    voiceState,
    recordingDuration,
    isRecording: voiceState === 'recording',
    isProcessing: voiceState === 'transcribing',
    isActive: voiceState !== 'idle',
    startRecording,
    stopRecording,
    cancelRecording,
  };
}
