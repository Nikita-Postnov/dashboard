const test = require('node:test');
const assert = require('node:assert/strict');
const {start} = require('./miniapp_voice_silence.js');
const fs = require('node:fs');

function harness() {
  let currentTime = 0;
  let amplitude = 0;
  let tick = null;
  let intervals = 0;
  let closed = 0;
  let disconnected = 0;
  let stopped = 0;
  let noSpeech = 0;
  let intervalCleared = false;
  const rec = {
    state: 'recording',
    stop() { assert.equal(this.state, 'recording'); this.state = 'inactive'; stopped++; },
  };
  class FakeContext {
    constructor() { this.state = 'running'; }
    createMediaStreamSource() {
      return { connect() {}, disconnect() { disconnected++; } };
    }
    createGain() {
      return {gain:{value:1}, connect() {}, disconnect() {}};
    }
    createAnalyser() {
      return {
        fftSize: 0,
        connect() {},
        disconnect() {},
        getByteTimeDomainData(samples) {
          const value = Math.min(127, Math.round(amplitude * 128));
          samples.fill(128 + value);
        },
      };
    }
    close() { closed++; return Promise.resolve(); }
  }
  const dispose = start({}, rec, () => { noSpeech++; }, {
    AudioContext: FakeContext,
    now: () => currentTime,
    setInterval(fn, ms) { assert.equal(ms, 75); intervals++; tick = fn; return intervals; },
    clearInterval() { intervalCleared = true; },
  });
  return {
    rec, dispose,
    advance(ms, rms) {
      amplitude = rms;
      const n = Math.ceil(ms / 75);
      for (let i = 0; i < n; i++) {
        currentTime += 75;
        tick();
      }
    },
    result() { return {stopped, noSpeech, closed, disconnected, intervalCleared}; },
  };
}

test('one utterance ends once after 1.3 seconds of quiet', () => {
  const h = harness();
  h.advance(450, 0.10);
  h.advance(1200, 0.001);
  assert.equal(h.result().stopped, 0);
  h.advance(150, 0.001);
  assert.deepEqual(h.result(), {stopped:1, noSpeech:0, closed:1, disconnected:1, intervalCleared:true});
  h.advance(1000, 0.001);
  assert.equal(h.result().stopped, 1);
});

test('natural pause shorter than threshold does not cut off a sentence', () => {
  const h = harness();
  h.advance(375, 0.09);
  h.advance(975, 0.001);
  h.advance(375, 0.09);
  assert.equal(h.result().stopped, 0);
  h.advance(1350, 0.001);
  assert.equal(h.result().stopped, 1);
});

test('initial silence does not prematurely end recording', () => {
  const h = harness();
  h.advance(3000, 0.001);
  assert.equal(h.result().stopped, 0);
  h.advance(300, 0.10);
  h.advance(1350, 0.001);
  assert.equal(h.result().stopped, 1);
});

test('brief sharp noise is not treated as a spoken command', () => {
  const h = harness();
  h.advance(75, 0.20);
  h.advance(2500, 0.001);
  assert.equal(h.result().stopped, 0);
  assert.equal(h.result().noSpeech, 0);
});

test('no speech cancels capture after 12 seconds without transcription', () => {
  const h = harness();
  h.advance(12000, 0.001);
  assert.equal(h.result().stopped, 1);
  assert.equal(h.result().noSpeech, 1);
  assert.equal(h.result().closed, 1);
});

test('manual stop releases audio monitoring resources', () => {
  const h = harness();
  h.advance(400, 0.10);
  h.rec.state = 'inactive';
  h.dispose();
  h.dispose();
  assert.equal(h.result().closed, 1);
  assert.equal(h.result().disconnected, 1);
  assert.equal(h.result().stopped, 0);
});

test('no audio context retains manual recording behavior', () => {
  const dispose = start({}, {state:'recording'}, null, {
    AudioContext: undefined,
    setInterval() { throw Error('should not run'); },
  });
  assert.equal(typeof dispose, 'function');
  dispose();
});

test('MiniApp connects silence monitor to quick microphone recording', () => {
  const html = fs.readFileSync('./miniapp.html', 'utf8');
  const server = fs.readFileSync('./dashboard.py', 'utf8');
  assert.match(html, /<script src="\/miniapp\/voice-silence\.js"><\/script>/);
  assert.match(html, /silenceCleanup = window\.NPVoiceSilence\.start\(stream, rec,/);
  assert.match(html, /if \(silenceCleanup\) \{ silenceCleanup\(\); silenceCleanup = null; \}/);
  assert.match(server, /@app\.get\("\/miniapp\/voice-silence\.js"\)/);
});
