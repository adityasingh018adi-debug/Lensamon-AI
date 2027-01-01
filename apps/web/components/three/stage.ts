/**
 * Runs one 3D scene in a page element: draws only while visible, caps the frame rate, lowers quality on weak
 * graphics, keeps a still frame for people who asked for less motion, and frees everything when it stops.
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

export type SceneLabel = { text: string; x: number; y: number; show: boolean; alert: boolean };
export type Options = { still: boolean; onFail: () => void; onLabels: (l: SceneLabel[]) => void };
type Run = {
  update: (time: number, dt: number) => void; labels: () => SceneLabel[];
  /** Vertical field of view, and the width/height below which it widens so the scene still fits. */
  fov: number; fit: number; stillAt: number;
  /** Seconds of movement before the scene rests to save battery. It moves again after wake() or when it comes back into view. */
  rest?: number;
};
/** Stops the scene when called. redraw() paints once if nothing is moving. */
export type Running = (() => void) & { redraw: () => void; wake: () => void };

/**
 * Puts the camera as close as it can be while every point stays in the picture, and centres them, for any shape of box.
 * `turn` is the angle around the scene, `tilt` the angle above the floor, `margin` the share of the picture left free.
 */
export function frame(eye: THREE.PerspectiveCamera, points: THREE.Vector3[], turn: number, tilt: number, margin = 0.06) {
  const back = new THREE.Vector3(Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), Math.cos(turn) * Math.cos(tilt));
  const right = new THREE.Vector3(Math.cos(turn), 0, -Math.sin(turn)), up = back.clone().cross(right);
  const tall = Math.tan(THREE.MathUtils.degToRad(eye.fov / 2)) * (1 - margin), wide = tall * eye.aspect;
  const fit = (axis: THREE.Vector3, t: number) => {
    let a = -Infinity, b = -Infinity;
    for (const p of points) { const s = p.dot(axis) / t, z = p.dot(back); a = Math.max(a, s + z); b = Math.max(b, z - s); }
    return { far: (a + b) / 2, shift: (t * (a - b)) / 2 };
  };
  const x = fit(right, wide), y = fit(up, tall), far = Math.max(x.far, y.far);
  eye.position.copy(back).multiplyScalar(far).addScaledVector(right, x.shift).addScaledVector(up, y.shift);
  eye.up.set(0, 1, 0); eye.lookAt(eye.position.clone().sub(back));
}

/** Throws when WebGL is not available. `run` returns a stop function. */
export function openStage(host: HTMLElement, o: Options, shadows = false) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = shadows; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  let ratio = Math.min(devicePixelRatio || 1, 1.75);
  renderer.setPixelRatio(ratio);
  host.appendChild(renderer.domElement);
  renderer.domElement.style.cssText = "display:block;width:100%;height:100%";

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
  const env = pmrem.fromScene(room, 0.04);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.42;
  room.dispose(); pmrem.dispose();
  const eye = new THREE.PerspectiveCamera(36, 1, 0.1, 120);

  function run({ update, labels, fov, fit, stillAt, rest }: Run): Running {
    let raf = 0, woke = 0, last = 0, clock = o.still ? stillAt : 0, visible = true, dead = false, slow = 0;
    const draw = () => { renderer.render(scene, eye); o.onLabels(labels()); };
    function resize() {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      eye.aspect = w / h;
      eye.fov = Math.min(62, 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) * Math.max(1, fit / eye.aspect))));
      eye.updateProjectionMatrix();
      if (!raf) { update(clock, 0); draw(); }
    }
    const FRAME = 1000 / 45;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const gap = now - last;
      if (gap < FRAME - 2) return;
      last = now;
      if (rest && now - woke > rest * 1000) { pause(); return; }
      const dt = Math.min(0.05, gap / 1000);
      clock += dt;
      update(clock, dt); draw();
      // Weak graphics: first draw fewer pixels, then stop and keep one still picture.
      if (gap < 1000) slow = gap > 55 ? slow + Math.ceil(gap / 100) : Math.max(0, slow - 1);
      if (slow > 40) {
        slow = 0;
        if (ratio > 0.8) { ratio = Math.max(0.75, ratio / 1.6); renderer.setPixelRatio(ratio); resize(); } else { o.still = true; pause(); clock = stillAt; update(clock, 0); draw(); }
      }
    };
    const pause = () => { cancelAnimationFrame(raf); raf = 0; };
    const sync = () => {
      if (dead || o.still) return;
      if (visible && document.visibilityState === "visible") { if (!raf) { last = woke = performance.now(); raf = requestAnimationFrame(loop); } } else pause();
    };
    const watch = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; sync(); }); watch.observe(host);
    const size = new ResizeObserver(resize); size.observe(host);
    document.addEventListener("visibilitychange", sync);
    const lost = (e: Event) => { e.preventDefault(); stop(); o.onFail(); };
    renderer.domElement.addEventListener("webglcontextlost", lost);
    function stop() {
      if (dead) return;
      dead = true; pause(); watch.disconnect(); size.disconnect(); document.removeEventListener("visibilitychange", sync);
      renderer.domElement.removeEventListener("webglcontextlost", lost);
      scene.traverse((x) => { const m = x as THREE.Mesh; m.geometry?.dispose(); for (const mat of [m.material].flat()) mat?.dispose(); });
      env.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); // browsers allow only a few 3D contexts at once
    }
    resize(); sync();
    return Object.assign(stop, { redraw: () => { if (!raf && !dead) { update(clock, 0); draw(); } }, wake: () => { woke = performance.now(); sync(); } });
  }
  return { scene, eye, run };
}
