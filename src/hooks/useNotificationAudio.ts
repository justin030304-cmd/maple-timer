import { scheduleNotificationTones } from '../lib/notificationTones';
import { useCallback, useEffect, useRef, useState } from 'react';
import { resolveMonitorAudio } from '../lib/monitorAudio';
import type { Monitor, Settings } from '../types';
import { getKoreanVoices, SpeechNotifier } from '../lib/speech';

export function useNotificationAudio(settings: Settings, notify: (message: string) => void) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [audioReady, setAudioReady] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [testing, setTesting] = useState(false);
  const speechRef = useRef<SpeechNotifier | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const unlocked = useRef(false);
  const audioEpoch = useRef(0);
  const monitorEpochs = useRef(new Map<string, number>());
  const previewMonitor = useRef<string | undefined>(undefined);
  const oscillators = useRef(new Map<OscillatorNode, string | undefined>());
  const mounted = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const stop = useCallback((monitorId?: string) => {
    if (monitorId === undefined) audioEpoch.current++;
    else monitorEpochs.current.set(monitorId, (monitorEpochs.current.get(monitorId) ?? 0) + 1);
    speechRef.current?.stop(monitorId);
    for (const [oscillator, owner] of oscillators.current) {
      if (monitorId !== undefined && owner !== monitorId) continue;
      try { oscillator.stop(); } catch { /* Already ended. */ }
      oscillators.current.delete(oscillator);
    }
    if (monitorId === undefined || previewMonitor.current === monitorId) setTesting(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    const synthesis = typeof window.speechSynthesis === 'undefined' ? null : window.speechSynthesis;
    const updateVoices = () => {
      try {
        const available = getKoreanVoices(synthesis?.getVoices() ?? []);
        setVoices(available);
        if (available.length) setVoiceError('');
      } catch {
        setVoices([]);
        setVoiceError('기기의 음성 목록을 불러오지 못했습니다. 기본 알림음을 사용해 주세요.');
      }
    };
    updateVoices();
    synthesis?.addEventListener('voiceschanged', updateVoices);
    // Some browsers populate the voice list late without dispatching an initial event.
    const retry = window.setTimeout(updateVoices, 1200);
    return () => {
      mounted.current = false;
      clearTimeout(retry);
      synthesis?.removeEventListener('voiceschanged', updateVoices);
      audioEpoch.current++;
      oscillators.current.forEach((_, oscillator) => { try { oscillator.stop(); } catch { /* Already ended. */ } });
      oscillators.current.clear();
      speechRef.current?.stop();
      speechRef.current = null;
      void contextRef.current?.close();
      contextRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!settings.soundEnabled) stop();
  }, [settings.soundEnabled, stop]);
  useEffect(() => { stop(); setVoiceError(''); }, [settings.notificationSound, settings.voiceURI, stop]);

  // Call from the share button before awaiting the browser's screen picker.
  // Resume silently so starting a session does not play a test notification.
  const prepare = useCallback(async () => {
    try {
      const context = contextRef.current ?? new AudioContext();
      contextRef.current = context;
      await context.resume();
      if (!mounted.current || context.state !== 'running') return false;
      unlocked.current = true;
      setAudioReady(true);
      return true;
    } catch {
      if (mounted.current) notify('알림 소리를 준비하지 못했습니다. 아래 소리 활성화 버튼으로 다시 시도해 주세요.');
      return false;
    }
  }, [notify]);

  const chime = useCallback(async (kind: 'chime' | 'dingdong', volume: number, expiresAt?: number, monitorId?: string) => {
    const version = monitorId && monitorEpochs.current.get(monitorId);
    const epoch = audioEpoch.current;
    try {
      const context = contextRef.current ?? new AudioContext();
      contextRef.current = context;
      await context.resume();
      if (monitorId && version !== monitorEpochs.current.get(monitorId)) return false;
      if (!mounted.current || epoch !== audioEpoch.current || context.state !== 'running') return false;
      if (expiresAt !== undefined && Date.now() >= expiresAt) return false;
      unlocked.current = true;
      setAudioReady(true);
      if (volume === 0) return true;
      const nodes = scheduleNotificationTones(context, kind, volume, settingsRef.current.alertBoost);
      for (const oscillator of nodes) {
        oscillators.current.set(oscillator, monitorId);
        const cleanup = oscillator.onended;
        oscillator.onended = (event) => { oscillators.current.delete(oscillator); cleanup?.call(oscillator, event); };
      }
      return true;
    } catch {
      if (mounted.current) notify('알림음을 재생할 수 없습니다. 브라우저의 소리 권한을 확인해 주세요.');
      return false;
    }
  }, [notify]);

  const speak = useCallback(async (message: string, force = false, monitor?: Monitor, expiresAt?: number) => {
    const current = settingsRef.current;
    if (!force && (!current.soundEnabled || !unlocked.current)) return false;
    const profile = resolveMonitorAudio(current, message, monitor);
    if (profile.sound === 'silent') return false;
    if (profile.sound === 'chime' || profile.sound === 'dingdong') return chime(profile.sound, profile.volume, expiresAt, monitor?.id);
    if (expiresAt !== undefined && Date.now() >= expiresAt) return false;
    const epoch = audioEpoch.current;
    speechRef.current ??= new SpeechNotifier();
    return speechRef.current.say(profile.text, {
      monitorId: monitor?.id,
      expiresAt,
      volume: profile.volume,
      rate: current.speechRate,
      voiceURI: profile.voiceURI,
      onStart: () => {
        if (!mounted.current) return;
        unlocked.current = true;
        setAudioReady(true);
        setTesting(false);
        setVoiceError('');
      },
      onEnd: () => { if (mounted.current) setTesting(false); },
      onError: (reason) => {
        if (!mounted.current || epoch !== audioEpoch.current) return;
        setTesting(false);
        setVoiceError(reason);
      },
    });
  }, [chime]);

  const preview = useCallback(async (monitor?: Monitor) => {
    stop();
    previewMonitor.current = monitor?.id;
    setTesting(true);
    const message = monitor ? `${monitor.name} 알림입니다.` : settingsRef.current.huntMode === 'mana'
      ? '알림 음성을 확인합니다. 마나 소모가 멈추면 알려드릴게요.'
      : '알림 음성을 확인합니다. 경험치 영역에 변화가 없으면 알려드릴게요.';
    const result = await speak(message, true, monitor);
    if (!result || resolveMonitorAudio(settingsRef.current, message, monitor).sound !== 'speech') setTesting(false);
    return result;
  }, [speak, stop]);

  const speakAlert = useCallback((message: string, monitor?: Monitor, expiresAt?: number) => speak(message, false, monitor, expiresAt), [speak]);
  return { voices, audioReady, voiceError, testing, prepare, preview, speakAlert, stop };
}
