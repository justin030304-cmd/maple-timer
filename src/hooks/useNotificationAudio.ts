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
  const oscillators = useRef(new Set<OscillatorNode>());
  const mounted = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const stop = useCallback(() => {
    audioEpoch.current++;
    speechRef.current?.stop();
    oscillators.current.forEach(oscillator => { try { oscillator.stop(); } catch { /* Already ended. */ } });
    oscillators.current.clear();
    setTesting(false);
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
      oscillators.current.forEach(oscillator => { try { oscillator.stop(); } catch { /* Already ended. */ } });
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
  useEffect(() => { stop(); }, [settings.notificationSound, settings.voiceURI, stop]);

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

  const chime = useCallback(async (kind: 'chime' | 'dingdong' | 'speechLeadIn', volume: number, expiresAt?: number) => {
    const epoch = audioEpoch.current;
    try {
      const context = contextRef.current ?? new AudioContext();
      contextRef.current = context;
      await context.resume();
      if (!mounted.current || epoch !== audioEpoch.current || context.state !== 'running') return false;
      if (expiresAt !== undefined && Date.now() >= expiresAt) return false;
      unlocked.current = true;
      setAudioReady(true);
      if (volume === 0) return true;
      // The speech cue has its own level. Only standalone bells use extra gain.
      const cue = kind === 'speechLeadIn';
      const nodes = scheduleNotificationTones(context, cue ? 'chime' : kind, volume, cue ? 1 : settingsRef.current.alertBoost);
      for (const oscillator of nodes) {
        oscillators.current.add(oscillator);
        const cleanup = oscillator.onended;
        oscillator.onended = (event) => { oscillators.current.delete(oscillator); cleanup?.call(oscillator, event); };
      }
      return true;
    } catch {
      if (mounted.current) notify('알림음을 재생할 수 없습니다. 브라우저의 소리 권한을 확인해 주세요.');
      return false;
    }
  }, [notify]);

  const hasVoice = voices.length > 0;
  const speak = useCallback(async (message: string, force = false, monitor?: Monitor, expiresAt?: number) => {
    const current = settingsRef.current;
    if (!force && (!current.soundEnabled || !unlocked.current)) return false;
    const profile = resolveMonitorAudio(current, message, monitor);
    if (profile.sound === 'silent') return false;
    if (profile.sound === 'chime' || profile.sound === 'dingdong') return chime(profile.sound, profile.volume, expiresAt);
    const epoch = audioEpoch.current;
    let leadInPlayed = false;
    // Without a Korean voice, leave the full standalone fallback to useFallback.
    if (hasVoice && profile.leadInVolume > 0) {
      leadInPlayed = await chime('speechLeadIn', profile.leadInVolume, expiresAt);
      // Let the attention tone finish so it does not cover the spoken words.
      if (leadInPlayed) await new Promise<void>(resolve => window.setTimeout(resolve, 1150));
      if (!mounted.current || epoch !== audioEpoch.current || (!force && !settingsRef.current.soundEnabled)) return false;
    }
    if (expiresAt !== undefined && Date.now() >= expiresAt) return leadInPlayed;
    speechRef.current ??= new SpeechNotifier();
    let fallback: Promise<boolean> | null = null;
    const useFallback = (reason: string) => {
      if (!mounted.current || epoch !== audioEpoch.current) return;
      setTesting(false);
      setVoiceError(reason);
      if (!force && !settingsRef.current.soundEnabled) return;
      fallback ??= leadInPlayed ? Promise.resolve(true) : chime('chime', profile.volume, expiresAt);
    };
    const accepted = speechRef.current.say(profile.text, {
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
      onError: useFallback,
    });
    if (!accepted) {
      if (!fallback) useFallback('한국어 음성을 사용할 수 없어 기본 알림음을 사용합니다.');
      return fallback ? await fallback : false;
    }
    return true;
  }, [chime, hasVoice]);

  const preview = useCallback(async (monitor?: Monitor) => {
    stop();
    setTesting(true);
    const message = monitor ? `${monitor.name} 알림입니다.` : '알림 음성을 확인합니다. 경험치 영역에 변화가 없으면 알려드릴게요.';
    const result = await speak(message, true, monitor);
    if (!result || resolveMonitorAudio(settingsRef.current, message, monitor).sound !== 'speech') setTesting(false);
    return result;
  }, [speak, stop]);

  const speakAlert = useCallback((message: string, monitor?: Monitor, expiresAt?: number) => speak(message, false, monitor, expiresAt), [speak]);
  return { voices, audioReady, voiceError, testing, prepare, preview, speakAlert, stop };
}
