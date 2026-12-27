export type NotificationSoundMode = "default" | "custom";

export type NotificationSoundSettings = {
  enabled: boolean;
  mode: NotificationSoundMode;
  customFileName: string | null;
  customDisplayName: string | null;
  volume: number;
};

export type RunNotificationStatus =
  | "completed"
  | "failed"
  | "budget_exhausted"
  | "aborted"
  | "preview";

export type ChimeNote = {
  frequency: number;
  delaySec: number;
  durationSec: number;
  gain: number;
  shimmerRatio?: number;
};

export const DEFAULT_NOTIFICATION_SOUND_SETTINGS: NotificationSoundSettings = {
  enabled: true,
  mode: "default",
  customFileName: null,
  customDisplayName: null,
  volume: 0.72,
};

export function notificationSoundUrl(fileName: string): string {
  return `vibe-media://notification-sound/${encodeURIComponent(fileName)}`;
}

export function normalizeNotificationSoundSettingsClient(
  raw: Partial<NotificationSoundSettings> | null | undefined,
): NotificationSoundSettings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  }
  const customFileName = typeof raw.customFileName === "string" && raw.customFileName.trim()
    ? raw.customFileName.trim()
    : null;
  const mode: NotificationSoundMode = raw.mode === "custom" && customFileName ? "custom" : "default";
  const customDisplayName = customFileName
    ? (typeof raw.customDisplayName === "string" && raw.customDisplayName.trim()
      ? raw.customDisplayName.trim()
      : customFileName)
    : null;
  const numericVolume = Number(raw.volume);
  const volume = Number.isFinite(numericVolume)
    ? Number(Math.min(1, Math.max(0, numericVolume)).toFixed(2))
    : DEFAULT_NOTIFICATION_SOUND_SETTINGS.volume;
  return {
    enabled: raw.enabled !== false,
    mode,
    customFileName,
    customDisplayName,
    volume,
  };
}

// Warm glass-marimba harmonic phrases (never OS system ding).
export function getDefaultChimeNotes(status: RunNotificationStatus = "completed"): readonly ChimeNote[] {
  if (status === "failed" || status === "budget_exhausted") {
    return [
      { frequency: 659.25, delaySec: 0, durationSec: 0.42, gain: 0.24, shimmerRatio: 2 },
      { frequency: 523.25, delaySec: 0.085, durationSec: 0.64, gain: 0.22, shimmerRatio: 2 },
    ];
  }
  if (status === "aborted") {
    return [
      { frequency: 587.33, delaySec: 0, durationSec: 0.36, gain: 0.2, shimmerRatio: 2 },
      { frequency: 440, delaySec: 0.08, durationSec: 0.52, gain: 0.18, shimmerRatio: 2 },
    ];
  }
  // Serene Fmaj9 ascending crystalline bloom
  return [
    { frequency: 698.46, delaySec: 0, durationSec: 0.55, gain: 0.2, shimmerRatio: 2 },
    { frequency: 880, delaySec: 0.06, durationSec: 0.65, gain: 0.22, shimmerRatio: 2 },
    { frequency: 1046.5, delaySec: 0.125, durationSec: 0.78, gain: 0.24, shimmerRatio: 1.5 },
    { frequency: 1567.98, delaySec: 0.2, durationSec: 0.95, gain: 0.15, shimmerRatio: 2 },
  ];
}

let sharedAudioContext: AudioContext | null = null;
let activeCustomAudio: HTMLAudioElement | null = null;

function resolveAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    sharedAudioContext = new Ctor();
  }
  return sharedAudioContext;
}

export async function playDefaultChime(
  volume: number,
  status: RunNotificationStatus = "completed",
): Promise<boolean> {
  const level = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : DEFAULT_NOTIFICATION_SOUND_SETTINGS.volume));
  if (level <= 0) return false;
  const ctx = resolveAudioContext();
  if (!ctx) return false;

  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const now = ctx.currentTime + 0.012;
    const master = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(3400, now);
    filter.Q.setValueAtTime(0.7, now);
    master.gain.setValueAtTime(level * 0.62, now);

    filter.connect(master);
    master.connect(ctx.destination);

    const notes = getDefaultChimeNotes(status);
    for (const note of notes) {
      const start = now + note.delaySec;
      const stop = start + note.durationSec;

      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.frequency, start);

      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(note.gain, start + 0.014);
      env.gain.exponentialRampToValueAtTime(0.0001, stop);

      osc.connect(env);
      env.connect(filter);
      osc.start(start);
      osc.stop(stop + 0.02);

      if (note.shimmerRatio) {
        const shimmerOsc = ctx.createOscillator();
        const shimmerEnv = ctx.createGain();
        shimmerOsc.type = "triangle";
        shimmerOsc.frequency.setValueAtTime(note.frequency * note.shimmerRatio, start);
        shimmerEnv.gain.setValueAtTime(0.0001, start);
        shimmerEnv.gain.linearRampToValueAtTime(note.gain * 0.16, start + 0.01);
        shimmerEnv.gain.exponentialRampToValueAtTime(0.0001, start + note.durationSec * 0.62);
        shimmerOsc.connect(shimmerEnv);
        shimmerEnv.connect(filter);
        shimmerOsc.start(start);
        shimmerOsc.stop(start + note.durationSec * 0.65);
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function playNotificationSound(
  rawSettings: NotificationSoundSettings | null | undefined,
  status: RunNotificationStatus = "completed",
): Promise<void> {
  const settings = normalizeNotificationSoundSettingsClient(rawSettings);
  if (!settings.enabled || settings.volume <= 0) return;

  if (activeCustomAudio) {
    try {
      activeCustomAudio.pause();
      activeCustomAudio.currentTime = 0;
    } catch {
      // Ignore cleanup errors on stale audio instances.
    }
    activeCustomAudio = null;
  }

  if (settings.mode === "custom" && settings.customFileName && typeof Audio !== "undefined") {
    try {
      const audio = new Audio(notificationSoundUrl(settings.customFileName));
      audio.volume = settings.volume;
      activeCustomAudio = audio;
      audio.addEventListener("ended", () => {
        if (activeCustomAudio === audio) activeCustomAudio = null;
      }, { once: true });
      await audio.play();
      return;
    } catch {
      if (activeCustomAudio) activeCustomAudio = null;
      // Fall back to the built-in refined chime if custom playback fails.
    }
  }

  await playDefaultChime(settings.volume, status);
}

/** Plays completion chime only when the app is in the background (matching OS popup gating). */
export function shouldPlayRunCompletionSound(input: {
  readonly hasDesktopBridge: boolean;
  readonly desktopNotificationShown?: boolean;
  readonly visibilityState?: string;
  readonly hasFocus?: boolean;
}): boolean {
  if (input.hasDesktopBridge) {
    return input.desktopNotificationShown === true;
  }
  return input.visibilityState !== "visible" || input.hasFocus === false;
}
