// Core signal processing for clap-based decay and RT60 estimation.
// This module is written in a functional style so it can be unit tested
// without touching Web Audio directly.

/**
 * Compute short-time RMS energy from a mono PCM buffer.
 *
 * @param {Float32Array} samples - Mono audio samples in [-1, 1].
 * @param {number} sampleRate - Samples per second.
 * @param {number} windowMs - RMS window length in milliseconds.
 * @param {number} hopMs - Hop size in milliseconds.
 * @returns {{ times: Float32Array, energies: Float32Array }}
 */
export function computeRmsEnvelope(samples, sampleRate, windowMs = 10, hopMs = 5) {
  const windowSize = Math.max(1, Math.round((windowMs / 1000) * sampleRate));
  const hopSize = Math.max(1, Math.round((hopMs / 1000) * sampleRate));
  const frameCount = 1 + Math.max(0, Math.floor((samples.length - windowSize) / hopSize));

  const energies = new Float32Array(frameCount);
  const times = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    const start = i * hopSize;
    let sumSq = 0;
    for (let j = 0; j < windowSize; j++) {
      const s = samples[start + j] || 0;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / windowSize);
    energies[i] = rms * rms; // energy
    times[i] = (start + windowSize / 2) / sampleRate;
  }

  return { times, energies };
}

/**
 * Convert energy envelope to decibels, normalised to 0 dB at max energy.
 *
 * @param {Float32Array} energies
 * @returns {Float32Array}
 */
export function energiesToDb(energies) {
  let max = 0;
  for (let i = 0; i < energies.length; i++) {
    if (energies[i] > max) max = energies[i];
  }
  const floor = max > 0 ? max * 1e-6 : 1e-12;
  const out = new Float32Array(energies.length);
  for (let i = 0; i < energies.length; i++) {
    const e = energies[i] > floor ? energies[i] : floor;
    out[i] = 10 * Math.log10(e / max);
  }
  return out;
}

/**
 * Simple moving average smoothing on a Float32Array.
 *
 * @param {Float32Array} xs
 * @param {number} span - Number of samples in the smoothing window.
 * @returns {Float32Array}
 */
export function smooth(xs, span = 3) {
  const n = xs.length;
  if (span <= 1 || n === 0) return xs.slice();
  const out = new Float32Array(n);
  const half = Math.floor(span / 2);
  for (let i = 0; i < n; i++) {
    let start = Math.max(0, i - half);
    let end = Math.min(n - 1, i + half);
    let sum = 0;
    let count = 0;
    for (let j = start; j <= end; j++) {
      sum += xs[j];
      count++;
    }
    out[i] = sum / count;
  }
  return out;
}

/**
 * Detect the index of the main clap onset by finding the maximum energy frame.
 *
 * @param {Float32Array} energies
 * @returns {number} index of peak frame
 */
export function detectClapIndex(energies) {
  let maxIdx = 0;
  let maxVal = -Infinity;
  for (let i = 0; i < energies.length; i++) {
    if (energies[i] > maxVal) {
      maxVal = energies[i];
      maxIdx = i;
    }
  }
  return maxIdx;
}

/**
 * Fit a line y = a * t + b to (t, dB) points within a chosen decay range.
 * Uses ordinary least squares.
 *
 * @param {Float32Array} times
 * @param {Float32Array} db
 * @param {{minDb: number, maxDb: number}} range - e.g. {minDb: -25, maxDb: -5}
 * @returns {{slope: number, intercept: number, rSquared: number, count: number} | null}
 */
export function fitDecayLine(times, db, range) {
  const { minDb, maxDb } = range;
  let n = 0;
  let sumT = 0;
  let sumY = 0;
  let sumTT = 0;
  let sumTY = 0;

  for (let i = 0; i < times.length; i++) {
    const y = db[i];
    if (y <= maxDb && y >= minDb && Number.isFinite(y)) {
      const t = times[i];
      n++;
      sumT += t;
      sumY += y;
      sumTT += t * t;
      sumTY += t * y;
    }
  }

  if (n < 8) return null;

  const denom = n * sumTT - sumT * sumT;
  if (Math.abs(denom) < 1e-9) return null;

  const slope = (n * sumTY - sumT * sumY) / denom;
  const intercept = (sumY - slope * sumT) / n;

  // R^2 quality metric
  let ssTot = 0;
  let ssRes = 0;
  const meanY = sumY / n;
  for (let i = 0; i < times.length; i++) {
    const y = db[i];
    if (y <= maxDb && y >= minDb && Number.isFinite(y)) {
      const t = times[i];
      const yHat = slope * t + intercept;
      ssTot += (y - meanY) * (y - meanY);
      ssRes += (y - yHat) * (y - yHat);
    }
  }
  const rSquared = ssTot > 0 ? 1 - ssRes / ssTot : 0;

  return { slope, intercept, rSquared, count: n };
}

/**
 * Estimate RT60 from a short, bright excitation (e.g. a spoken “Hello”).
 *
 * @param {Float32Array} samples - Mono PCM data.
 * @param {number} sampleRate - Hz.
 * @returns {{
 *   rt60: number | null,
 *   rt60FromRange: {minDb: number, maxDb: number},
 *   decayTimes: Float32Array,
 *   decayDb: Float32Array,
 *   line: {slope: number, intercept: number, rSquared: number} | null,
 *   qualityFlags: string[]
 * }}
 */
export function estimateRt60FromClap(samples, sampleRate) {
  const qualityFlags = [];
  if (samples.length < sampleRate * 0.2) {
    qualityFlags.push("recording_too_short");
  }

  const { times, energies } = computeRmsEnvelope(samples, sampleRate, 10, 5);
  const db = smooth(energiesToDb(energies), 5);

  // Detect main clap and keep a window after it (e.g. up to 2.5 s).
  const peakIdx = detectClapIndex(energies);
  const maxTime = Math.min(times[times.length - 1], times[peakIdx] + 2.5);

  const decayTimes = [];
  const decayDb = [];
  for (let i = 0; i < times.length; i++) {
    if (times[i] >= times[peakIdx] && times[i] <= maxTime) {
      decayTimes.push(times[i] - times[peakIdx]); // relative to clap
      decayDb.push(db[i]);
    }
  }

  const tArr = Float32Array.from(decayTimes);
  const dArr = Float32Array.from(decayDb);

  // Simple SNR check: compare peak to tail median.
  const peakDb = dArr.length > 0 ? dArr[0] : -Infinity;
  const tailCount = Math.max(1, Math.floor(dArr.length * 0.2));
  const tailSlice = dArr.slice(-tailCount);
  let tailSorted = Array.from(tailSlice).sort((a, b) => a - b);
  const tailMedian = tailSorted[Math.floor(tailSorted.length / 2)];
  if (peakDb - tailMedian < 25) {
    qualityFlags.push("low_snr");
  }

  // Fit decay line between -5 and -25 dB for T20 style estimate.
  const range = { minDb: -25, maxDb: -5 };
  const fit = fitDecayLine(tArr, dArr, range);

  if (!fit) {
    qualityFlags.push("fit_failed");
    return {
      rt60: null,
      rt60FromRange: range,
      decayTimes: tArr,
      decayDb: dArr,
      line: null,
      qualityFlags,
    };
  }

  const { slope, intercept, rSquared } = fit;
  if (!Number.isFinite(slope) || slope >= 0) {
    qualityFlags.push("non_decaying");
  }
  if (rSquared < 0.85) {
    qualityFlags.push("noisy_decay");
  }

  // RT60 ≈ (60 / |slope|) using extrapolated straight line.
  const rt60 = slope < 0 ? 60 / Math.abs(slope) : null;

  if (rt60 == null || rt60 < 0.1 || rt60 > 5) {
    qualityFlags.push("rt60_out_of_range");
  }

  return {
    rt60,
    rt60FromRange: range,
    decayTimes: tArr,
    decayDb: dArr,
    line: { slope, intercept, rSquared },
    qualityFlags,
  };
}


