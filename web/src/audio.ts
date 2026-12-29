let audioContext: AudioContext | null = null;

export function unlockKernelSounds() {
  if (typeof window === "undefined") return;
  const Context = window.AudioContext;
  if (!Context) return;
  audioContext ??= new Context();
  if (audioContext.state === "suspended") void audioContext.resume().catch(() => {});
}

export function playKernelSound(kind: "complete" | "stop") {
  unlockKernelSounds();
  const context = audioContext;
  if (!context || context.state !== "running") return;
  const notes = kind === "complete" ? [523.25, 659.25, 783.99] : [392, 293.66];
  const spacing = kind === "complete" ? 0.13 : 0.1;
  const duration = kind === "complete" ? 0.38 : 0.22;
  const start = context.currentTime + 0.015;
  notes.forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const at = start + index * spacing;
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(frequency, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(kind === "complete" ? 0.055 : 0.045, at + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + duration + 0.01);
  });
}
