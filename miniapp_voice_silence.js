(function (root) {
  'use strict';

  var SILENCE_MS = 1300;
  var NO_SPEECH_MS = 12000;
  var VOICE_CONFIRM_MS = 225;
  var CHECK_MS = 75;

  function start(stream, recorder, onNoSpeech, options) {
    options = options || {};
    var AudioContextClass = options.AudioContext ||
      root.AudioContext || root.webkitAudioContext;
    if (!AudioContextClass || !stream || !recorder) return function () {};

    var context, source, analyser, mutedOutput, interval;
    var setIntervalFn = options.setInterval || root.setInterval.bind(root);
    var clearIntervalFn = options.clearInterval || root.clearInterval.bind(root);
    var now = options.now || function () { return root.performance.now(); };
    var ended = false;
    try {
      context = new AudioContextClass();
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      mutedOutput = context.createGain();
      mutedOutput.gain.value = 0;
      source.connect(analyser);
      analyser.connect(mutedOutput);
      mutedOutput.connect(context.destination);
      if (context.state === 'suspended') {
        var resumed = context.resume();
        if (resumed && typeof resumed.catch === 'function') resumed.catch(function () {});
      }
    } catch (_) {
      try { if (source) source.disconnect(); } catch (_) {}
      try { if (analyser) analyser.disconnect(); } catch (_) {}
      try { if (mutedOutput) mutedOutput.disconnect(); } catch (_) {}
      try { if (context) context.close(); } catch (_) {}
      return function () {};
    }

    var samples = new Uint8Array(analyser.fftSize);
    var began = now();
    var previous = began;
    var lastVoiceAt = began;
    var voiceDuration = 0;
    var heardSpeech = false;
    var backgroundLevel = 0.004;

    function cleanup() {
      if (ended) return;
      ended = true;
      if (interval != null) clearIntervalFn(interval);
      try { source.disconnect(); } catch (_) {}
      try { analyser.disconnect(); } catch (_) {}
      try { mutedOutput.disconnect(); } catch (_) {}
      try {
        var closed = context.close();
        if (closed && typeof closed.catch === 'function') closed.catch(function () {});
      } catch (_) {}
    }

    function finish(heardNothing) {
      if (ended || recorder.state !== 'recording') return;
      cleanup();
      if (heardNothing && typeof onNoSpeech === 'function') onNoSpeech();
      try { recorder.stop(); } catch (_) {}
    }

    function check() {
      if (ended) return;
      if (recorder.state !== 'recording') { cleanup(); return; }
      var t = now();
      var elapsed = Math.max(0, Math.min(200, t - previous));
      previous = t;
      try {
        analyser.getByteTimeDomainData(samples);
      } catch (_) {
        cleanup();
        return;
      }
      var energy = 0;
      for (var i = 0; i < samples.length; i++) {
        var sample = (samples[i] - 128) / 128;
        energy += sample * sample;
      }
      var rms = Math.sqrt(energy / samples.length);
      var threshold = Math.max(0.009, Math.min(0.05, backgroundLevel * 2.8));

      if (rms >= threshold) {
        voiceDuration += elapsed;
        lastVoiceAt = t;
        if (voiceDuration >= VOICE_CONFIRM_MS) heardSpeech = true;
      } else {
        voiceDuration = Math.max(0, voiceDuration - elapsed * 2);
        if (!heardSpeech) {
          backgroundLevel = backgroundLevel * 0.92 + Math.min(rms, 0.12) * 0.08;
        }
      }

      if (heardSpeech && t - lastVoiceAt >= SILENCE_MS) {
        finish(false);
      } else if (!heardSpeech && t - began >= NO_SPEECH_MS) {
        finish(true);
      }
    }

    interval = setIntervalFn(check, CHECK_MS);
    return cleanup;
  }

  root.NPVoiceSilence = { start: start };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.NPVoiceSilence;
})(typeof window !== 'undefined' ? window : globalThis);
