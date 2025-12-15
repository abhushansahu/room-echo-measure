import {
  computeRmsEnvelope,
  energiesToDb,
  estimateRt60FromClap,
} from "../src/decayEstimator.js";

function assertApproximatelyEqual(actual, expected, tolerance, message) {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tolerance) {
    throw new Error(
      message +
        ` (expected ~${expected}, got ${actual}, tol=${tolerance})`
    );
  }
}

function runTests() {
  const results = [];

  function test(name, fn) {
    try {
      fn();
      results.push({ name, ok: true });
    } catch (err) {
      console.error("Test failed:", name, err);
      results.push({ name, ok: false, error: err.message || String(err) });
    }
  }

  test("computeRmsEnvelope detects higher energy for large samples", () => {
    const sampleRate = 48000;
    const hi = new Float32Array(1024).fill(0.5);
    const lo = new Float32Array(1024).fill(0.1);
    const hiEnv = computeRmsEnvelope(hi, sampleRate, 10, 10);
    const loEnv = computeRmsEnvelope(lo, sampleRate, 10, 10);
    if (!(hiEnv.energies[0] > loEnv.energies[0])) {
      throw new Error("Expected higher energy for larger amplitude");
    }
  });

  test("energiesToDb normalises peak to 0 dB", () => {
    const db = energiesToDb(Float32Array.from([0.1, 1, 0.01]));
    const max = Math.max(...db);
    assertApproximatelyEqual(max, 0, 1e-6, "Peak should be ~0 dB");
  });

  test("estimateRt60FromClap returns finite RT60 for simple exponential decay", () => {
    const sampleRate = 48000;
    const duration = 2.0;
    const n = Math.floor(sampleRate * duration);
    const samples = new Float32Array(n);
    const tau = 0.5;
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      samples[i] = Math.exp(-t / tau);
    }

    const result = estimateRt60FromClap(samples, sampleRate);
    if (!Number.isFinite(result.rt60)) {
      throw new Error("Expected finite RT60 estimate");
    }
  });

  return results;
}

export function runAllDecayEstimatorTests() {
  const results = runTests();
  const container = document.getElementById("testResults");
  if (!container) {
    console.log("Test results:", results);
    return;
  }
  container.innerHTML = "";
  results.forEach((r) => {
    const div = document.createElement("div");
    div.textContent = `${r.ok ? "✅" : "❌"} ${r.name}${
      r.ok ? "" : " — " + r.error
    }`;
    container.appendChild(div);
  });
}


