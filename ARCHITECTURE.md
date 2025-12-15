## Room Echo Web Prototype – Architecture & Team Split

### High-level components

- `index.html`
  - Mobile-first UI shell and layout for measurement and visualisation.
  - Loads `src/main.js` as an ES module.
- `src/main.js`
  - Orchestrates the measurement flow: microphone capture, buffering, triggering analysis, and updating the UI.
  - Owns only side-effectful concerns (DOM, Web Audio, permissions).
- `src/decayEstimator.js`
  - Pure, testable functional core of the clap-based RT60 estimator.
  - Implements:
    - RMS envelope computation
    - Energy → dB conversion and smoothing
    - Clap peak detection
    - Decay line fitting and RT60 estimation
    - Simple quality flags (SNR, fit quality, range checks)
- `tests/decayEstimator.test.js`
  - Lightweight in-browser unit tests for the estimator functions.
  - Asserts basic behaviour on synthetic signals (e.g. simple exponential decay).
- `test-runner.html`
  - Minimal test harness page to run the unit tests in any modern browser.

### Data flow (simplified)

1. User taps “Tap, then clap once”.
2. `main.js`:
   - Requests `getUserMedia` audio stream with processing disabled where possible.
   - Creates `AudioContext` and `ScriptProcessorNode` to read PCM chunks.
   - Accumulates mono samples into a `Float32Array` while updating a live level meter.
3. After ~3 s or enough audio:
   - `main.js` concatenates all recorded chunks into one buffer.
   - Calls `estimateRt60FromClap(samples, sampleRate)` in `decayEstimator.js`.
4. `decayEstimator.js`:
   - Computes RMS envelope and converts to a normalised dB decay curve.
   - Finds the main clap peak and windows a decay segment relative to that peak.
   - Fits a straight line to the decay between roughly –5 dB and –25 dB.
   - Extrapolates RT60 from the fitted slope and attaches quality flags.
5. `main.js`:
   - Updates numeric RT60, qualitative description, liveliness gauge position, and chip-style quality hints.
   - Renders the decay curve and fitted line to the `<canvas>` element.

### Team roles

- Acoustics / Signal Processing
  - Owns the design of the decay estimator, window selection, and quality metrics.
  - Extends the estimator with per-band analysis or alternative excitation signals if needed.
- Web Audio / Frontend Engineering
  - Owns microphone capture, buffer management, and browser compatibility details.
  - Ensures responsive, jank-free UI updates on mobile devices.
- UX / Product Design
  - Owns the measurement flow, layout, copy, and visual system for interpreting RT60.
  - Iterates on visuals (curve, gauge, quality hints) based on user feedback.
- QA / Tooling
  - Extends the test harness and scenarios for synthetic and real-world recordings.
  - Validates behaviour across device/browser matrix and documents known limitations.


