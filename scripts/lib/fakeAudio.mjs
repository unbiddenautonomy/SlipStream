// scripts/lib/fakeAudio.mjs — a recording fake of the WebAudio API for the audio and music tests (plan 07 slice 12).
//
// Extends the fake context of plan reference/run-music.mjs with the node types audio.js needs (delay, compressor,
// buffers, the destination) and records two things:
//   ctx.log    every automation call: { name, kind: 'set' | 'target' | 'linear' | 'exp' | 'cancel', v, t, tau }
//   ctx.edges  every connection: { from, to } by node or parameter name ('gain3', 'gain3.gain', 'destination')
// The clock is ctx.currentTime, advanced by the test. Nothing makes a sound.

const PARAMS = ['gain', 'frequency', 'detune', 'Q', 'pan', 'delayTime', 'threshold', 'knee', 'ratio', 'attack', 'release', 'playbackRate'];

/** @param {{state?: 'suspended' | 'running', sampleRate?: number}} [opts] */
export function createFakeAudioContext(opts = {}) {
  const log = [], edges = [], nodes = [];
  let id = 0;
  const param = (name) => ({
    name, value: 0,
    setValueAtTime(v, t) { log.push({ name, kind: 'set', v, t }); this.value = v; return this; },
    setTargetAtTime(v, t, tau) { log.push({ name, kind: 'target', v, t, tau }); return this; },
    linearRampToValueAtTime(v, t) { log.push({ name, kind: 'linear', v, t }); return this; },
    exponentialRampToValueAtTime(v, t) {
      if (!(v > 0)) throw new RangeError(`${name}: exponential ramp to ${v}`);
      log.push({ name, kind: 'exp', v, t }); return this;
    },
    cancelScheduledValues(t) { log.push({ name, kind: 'cancel', t }); return this; },
  });
  const node = (kind) => {
    const n = {
      name: `${kind}${id++}`, kind, type: '', buffer: null, loop: false, started: false, stopped: false, onended: null,
      connect(dst) { edges.push({ from: n.name, to: dst.name }); return dst; },
      disconnect() { for (let k = edges.length - 1; k >= 0; k--) if (edges[k].from === n.name) edges.splice(k, 1); },
      start() { n.started = true; },
      stop() { n.stopped = true; },
    };
    for (const p of PARAMS) n[p] = param(`${n.name}.${p}`);
    nodes.push(n);
    return n;
  };
  const sampleRate = opts.sampleRate || 44100;
  const ctx = {
    currentTime: 0, sampleRate, state: opts.state || 'suspended', log, edges, nodes, closed: false,
    destination: { name: 'destination', kind: 'destination' },
    resume() { ctx.state = 'running'; return Promise.resolve(); },
    close() { ctx.state = 'closed'; ctx.closed = true; return Promise.resolve(); },
    createGain: () => node('gain'),
    createBiquadFilter: () => node('filter'),
    createOscillator: () => node('osc'),
    createBufferSource: () => node('src'),
    createStereoPanner: () => node('pan'),
    createDelay: () => node('delay'),
    createDynamicsCompressor: () => node('comp'),
    createBuffer(channels, length, rate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { numberOfChannels: channels, length, sampleRate: rate, duration: length / rate, getChannelData: (c) => data[c] };
    },
  };
  return ctx;
}

/**
 * A constructor usable as `new AudioContext()`; every context it makes is pushed to `Ctor.instances`.
 * @param {{state?: 'suspended' | 'running', sampleRate?: number}} [opts]
 */
export function fakeAudioContextClass(opts) {
  function FakeAudioContext() { const c = createFakeAudioContext(opts); FakeAudioContext.instances.push(c); return c; }
  FakeAudioContext.instances = [];
  return FakeAudioContext;
}

/** The last automation event on a parameter (by name), optionally of one kind. */
export function lastEvent(ctx, name, kind) {
  for (let k = ctx.log.length - 1; k >= 0; k--) { const e = ctx.log[k]; if (e.name === name && (!kind || e.kind === kind)) return e; }
  return null;
}

/** Names of the nodes or parameters a node feeds. */
export const targetsOf = (ctx, from) => ctx.edges.filter((e) => e.from === from).map((e) => e.to);
