import {
  estimateRt60FromClap,
  computeRmsEnvelope,
} from "./decayEstimator.js";

const measureButton = document.getElementById("measureButton");
const measureButtonLabel = document.getElementById("measureButtonLabel");
const repeatButton = document.getElementById("repeatButton");
const statusText = document.getElementById("statusText");
const levelMeter = document.getElementById("levelMeter");
const levelHint = document.getElementById("levelHint");
const canvas = document.getElementById("decayCanvas");
const rt60Value = document.getElementById("rt60Value");
const rt60Descriptor = document.getElementById("rt60Descriptor");
const livelinessIndicator = document.getElementById("livelinessIndicator");
const qualityChips = document.getElementById("qualityChips");

let audioContext = null;
let mediaStream = null;
let processor = null;
let recording = false;
let recordedSamples = [];
let currentSampleRate = 48000;

function setStatus(message, kind = "") {
  statusText.textContent = message;
  statusText.className = "status" + (kind ? " " + kind : "");
}

function setMeasuringUiState(isMeasuring) {
  recording = isMeasuring;
  measureButton.disabled = isMeasuring;
  repeatButton.disabled = isMeasuring;
  measureButtonLabel.textContent = isMeasuring
    ? "Listening for Hello…"
    : "Tap, then say Hello";
}

function updateLevelMeter(level) {
  const clamped = Math.max(0, Math.min(1, level));
  levelMeter.style.width = `${clamped * 100}%`;
}

function describeRt60(rt60) {
  if (rt60 == null || !Number.isFinite(rt60)) {
    return "Measurement did not converge. Try again with a clear, single clap.";
  }
  if (rt60 < 0.25) {
    return "Very dry room – great for speech clarity, might feel acoustically dead.";
  }
  if (rt60 < 0.6) {
    return "Balanced for speech – typical of small treated rooms or offices.";
  }
  if (rt60 < 1.2) {
    return "Noticeably live – closer to a living room or small hall.";
  }
  return "Very echoey – like a large hall, stairwell, or untreated open space.";
}

function rt60ToLivelinessPosition(rt60) {
  if (!Number.isFinite(rt60)) return 0;
  const clamped = Math.max(0.1, Math.min(3, rt60));
  const normalized = (clamped - 0.1) / (3 - 0.1);
  return normalized * 100;
}

function renderQualityChips(flags) {
  qualityChips.textContent = "";
  if (!flags || flags.length === 0) return;

  const labels = {
    low_snr: "Low contrast between clap and background – try clapping louder.",
    recording_too_short: "Recording window was too short.",
    fit_failed: "Could not find a clean exponential decay.",
    non_decaying: "Decay did not look like a typical room response.",
    noisy_decay: "Decay was noisy – try reducing background sounds.",
    rt60_out_of_range: "RT60 outside typical room range.",
  };

  flags.forEach((flag) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = labels[flag] || flag;
    qualityChips.appendChild(chip);
  });
}

function drawDecayCurve(result) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.clearRect(0, 0, width, height);

  ctx.fillStyle = "rgba(15,23,42,0.9)";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "rgba(148,163,184,0.25)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  const midY = height * 0.5;
  ctx.moveTo(0, midY);
  ctx.lineTo(width, midY);
  ctx.stroke();

  if (!result || !result.decayTimes || result.decayTimes.length === 0) {
    ctx.fillStyle = "rgba(148,163,184,0.7)";
    ctx.font = "11px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText("Run a measurement to see the decay curve.", 12, height / 2);
    return;
  }

  const times = result.decayTimes;
  const db = result.decayDb;
  const lastTime = times[times.length - 1] || 1;
  let minDb = 0;
  let maxDb = -60;
  for (let i = 0; i < db.length; i++) {
    if (db[i] < minDb) minDb = db[i];
    if (db[i] > maxDb) maxDb = db[i];
  }
  const yMin = Math.min(-60, minDb);

  ctx.strokeStyle = "rgba(56,189,248,0.9)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const yDb = db[i];
    const x = (t / lastTime) * width;
    const y = ((yDb - 0) / (yMin - 0)) * height;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  if (result.line && Number.isFinite(result.line.slope)) {
    const { slope, intercept } = result.line;
    const t0 = 0;
    const t1 = lastTime;
    const y0 = slope * t0 + intercept;
    const y1 = slope * t1 + intercept;
    ctx.strokeStyle = "rgba(248,250,252,0.7)";
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    const x0 = 0;
    const x1 = width;
    const yy0 = ((y0 - 0) / (yMin - 0)) * height;
    const yy1 = ((y1 - 0) / (yMin - 0)) * height;
    ctx.moveTo(x0, yy0);
    ctx.lineTo(x1, yy1);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

async function ensureAudioContext() {
  if (audioContext && audioContext.state !== "closed") {
    return audioContext;
  }
  audioContext = new (window.AudioContext || window.webkitAudioContext)();
  currentSampleRate = audioContext.sampleRate;
  return audioContext;
}

async function startCapture() {
  const constraints = {
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  };
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
    levelHint.textContent = "Say “Hello” once when the button is active.";
    setStatus("Listening… say a clear “Hello” and let the sound decay.", "success");
    return mediaStream;
  } catch (err) {
    console.error(err);
    setStatus("Microphone permission denied – cannot measure.", "error");
    throw err;
  }
}

function stopCapture() {
  if (processor) {
    processor.disconnect();
    processor.onaudioprocess = null;
    processor = null;
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  if (audioContext && audioContext.state !== "closed") {
    audioContext.close();
  }
  audioContext = null;
}

async function beginMeasurement() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("getUserMedia is not supported in this browser.", "error");
    return;
  }

  setMeasuringUiState(true);
  recordedSamples = [];

  try {
    const ctx = await ensureAudioContext();
    const stream = await startCapture();
    const source = ctx.createMediaStreamSource(stream);

    const bufferSize = 1024;
    processor = ctx.createScriptProcessor(bufferSize, 1, 1);

    processor.onaudioprocess = (event) => {
      if (!recording) return;
      const input = event.inputBuffer.getChannelData(0);
      recordedSamples.push(Float32Array.from(input));

      const { energies } = computeRmsEnvelope(input, ctx.sampleRate, 20, 20);
      let max = 0;
      for (let i = 0; i < energies.length; i++) {
        if (energies[i] > max) max = energies[i];
      }
      const amp = Math.sqrt(max);
      updateLevelMeter(amp * 1.5);

      if (recordedSamples.length * bufferSize > ctx.sampleRate * 3.0) {
        finishMeasurement();
      }
    };

    source.connect(processor);
    processor.connect(ctx.destination);

    levelHint.textContent = "We’re listening… say “Hello” now.";
  } catch (err) {
    console.error(err);
    setStatus("Unable to start audio capture.", "error");
    setMeasuringUiState(false);
  }
}

function finishMeasurement() {
  setMeasuringUiState(false);
  stopCapture();

  if (recordedSamples.length === 0) {
    setStatus("No audio captured – try again and say “Hello” once.", "error");
    return;
  }

  let totalLength = recordedSamples.reduce(
    (sum, arr) => sum + arr.length,
    0
  );
  const all = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of recordedSamples) {
    all.set(chunk, offset);
    offset += chunk.length;
  }

  const result = estimateRt60FromClap(all, currentSampleRate);

  if (result.rt60 == null) {
    setStatus(
      "Could not get a clean decay. Try a single, clear “Hello” and reduce background noise.",
      "warn"
    );
  } else {
    setStatus("Measurement complete.", "success");
  }

  const rt = result.rt60 && Number.isFinite(result.rt60) ? result.rt60 : null;
  rt60Value.textContent = rt ? result.rt60.toFixed(2) : "–.–";
  rt60Descriptor.textContent = describeRt60(rt);
  const pos = rt60ToLivelinessPosition(rt ?? 0);
  livelinessIndicator.style.left = `${pos}%`;
  renderQualityChips(result.qualityFlags || []);
  drawDecayCurve(result);
}

function resetForRepeat() {
  stopCapture();
  setStatus("");
  updateLevelMeter(0);
  setMeasuringUiState(false);
}

measureButton.addEventListener("click", () => {
  if (recording) return;
  beginMeasurement();
});

repeatButton.addEventListener("click", () => {
  if (recording) return;
  resetForRepeat();
});

window.addEventListener("beforeunload", () => {
  stopCapture();
});

drawDecayCurve(null);


