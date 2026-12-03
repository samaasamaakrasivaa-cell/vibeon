export const DICTATION_RATE = 16000;
export const DICTATION_MIN_SAMPLES = DICTATION_RATE * 0.4;
export const DICTATION_CHUNK_SAMPLES = DICTATION_RATE * 28;
export const DICTATION_MAX_SAMPLES = DICTATION_CHUNK_SAMPLES + DICTATION_MIN_SAMPLES;

export function hasDictationSignal(samples: readonly number[]) {
  // Ignore a click or single audio spike. Quiet speech can still exceed this threshold.
  let active = 0;
  for (const sample of samples) {
    if (Math.abs(sample) >= 0.002 && ++active >= DICTATION_RATE * 0.03) return true;
  }
  return false;
}
