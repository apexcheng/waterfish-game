import type { ReactionKind } from '../../shared/room/protocol';

let audio: AudioContext | undefined;

/** Call from the sound toggle's user gesture, never from a room update. */
export function unlockTableSound() {
  try {
    if (typeof window.AudioContext !== 'function') return;
    audio ??= new window.AudioContext();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  } catch {
    // The browser may disallow audio even during a user gesture.
  }
}

export function playTableSound(kind: ReactionKind | 'deal') {
  if (!audio || audio.state !== 'running') return;
  const context = audio;
  const notes = { deal: [680], knock: [160, 140], laugh: [420, 530, 630], nudge: [400, 550] }[kind];
  notes.forEach((frequency, index) => {
    const start = context.currentTime + index * 0.09;
    const end = start + (kind === 'deal' ? 0.035 : 0.085);
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = kind === 'knock' || kind === 'deal' ? 'triangle' : 'sine';
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(frequency * 0.7, end);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(kind === 'deal' ? 0.026 : 0.065, start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    oscillator.start(start);
    oscillator.stop(end);
  });
}
