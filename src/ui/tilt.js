// src/ui/tilt.js — the phone's motion sensor for Tilt mode: permission, readings, and what to do without them.
//
// createTilt({ onFail }) -> { start(), read(opts), setLevel(all), ready, stop() }
//   start()      begin listening. iOS asks the player, and only from inside a tap: anywhere else it turns the question down
//                unseen, unless it was answered before. So main.js calls this once at the start and again on every tap
//                while Tilt mode is chosen; calling it again is harmless.
//   onFail(why)  'refused' (the player said no) or 'missing' (no sensor, no HTTPS, or a sensor that stays silent); main.js
//                goes back to the stick. It is off again, so choosing Tilt once more tries once more.
// The angles become steering in tiltCore.js.
import { createTiltCore } from './tiltCore.js';

const CHECK = 250, SILENT = 6;   // ms, checks: this many in a row without one reading, there is no sensor. Counted in checks,
                                 // so a page busy loading, which delays readings and checks alike, is not taken for one.

export function createTilt({ onFail = () => {} } = {}) {
  const core = createTiltCore();
  let state = 'off', timer = 0;                    // off -> asking (iOS) -> on

  const screenAngle = () => {
    const a = globalThis.screen && screen.orientation ? screen.orientation.angle : window.orientation;
    return Number.isFinite(a) ? (a + 360) % 360 : 90;
  };
  const onRead = (e) => { if (core.feed(e.beta, e.gamma, screenAngle(), e.timeStamp / 1000)) { clearInterval(timer); timer = 0; } };
  function fail(why) { stop(); onFail(why); }
  function listen() {
    state = 'on';
    window.addEventListener('deviceorientation', onRead);
    let quiet = 0;
    timer = setInterval(() => { if (!document.hidden && ++quiet >= SILENT) fail('missing'); }, CHECK);
  }
  function start() {
    if (state !== 'off') return;
    const E = window.DeviceOrientationEvent;
    if (!E || window.isSecureContext === false) { fail('missing'); return; }
    if (typeof E.requestPermission !== 'function') { listen(); return; }
    state = 'asking';
    E.requestPermission().then((r) => { if (state !== 'asking') return; if (r === 'granted') listen(); else fail('refused'); }, () => { if (state === 'asking') state = 'off'; });
  }
  function stop() {
    clearInterval(timer); timer = 0;
    window.removeEventListener('deviceorientation', onRead);
    core.reset(); state = 'off';
  }
  return { start, stop, read: core.read, setLevel: core.setLevel, get ready() { return state === 'on' && core.ready; } };
}
