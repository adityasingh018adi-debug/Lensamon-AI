/** The 3D scene behind CameraScene. Everything is built in code: no model or texture files to download. */
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

export type SceneLabel = { text: string; x: number; y: number; show: boolean; alert: boolean };
type Options = { still: boolean; onFail: () => void; onLabels: (l: SceneLabel[]) => void };

const CYAN = 0x26d9ff, BLUE = 0x4285ff, RED = 0xf05252, GREEN = 0x22c98b;
const HEAD = new THREE.Vector3(0.1, 3.35, 0); // where the camera head turns
const PEOPLE = [
  { at: new THREE.Vector3(-1.75, 0, 1.9), alert: false }, { at: new THREE.Vector3(0.25, 0, 2.9), alert: false }, { at: new THREE.Vector3(2.15, 0, 1.75), alert: true },
];

/** Returns a stop function. Throws when WebGL is not available. */
export function startScene(host: HTMLElement, o: Options): () => void {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  let ratio = Math.min(devicePixelRatio || 1, 1.75);
  renderer.setPixelRatio(ratio);
  host.appendChild(renderer.domElement);
  renderer.domElement.style.cssText = "display:block;width:100%;height:100%";

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const env = pmrem.fromScene(room, 0.04);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.42;
  room.dispose(); pmrem.dispose();
  scene.fog = new THREE.Fog(0x0c1322, 9, 17);
  const eye = new THREE.PerspectiveCamera(36, 1, 0.1, 40);

  const key = new THREE.DirectionalLight(0xffffff, 2.1); key.position.set(-3, 6, 6);
  const rim = new THREE.DirectionalLight(BLUE, 3.2); rim.position.set(4, 3, -4);
  scene.add(key, rim);

  // ---- floor: fine grid that fades out, with the closed area marked
  const grid = new THREE.GridHelper(16, 32, 0x34445f, 0x223049);
  (grid.material as THREE.Material).transparent = true; (grid.material as THREE.Material).opacity = 0.6;
  scene.add(grid);
  const zone = flat(new THREE.RingGeometry(0.86, 0.9, 4, 1, Math.PI / 4), RED, 0.75); zone.position.set(2.15, 0.012, 1.75);
  const zoneFill = flat(new THREE.CircleGeometry(0.86, 4, Math.PI / 4), RED, 0.1); zoneFill.position.set(2.15, 0.01, 1.75);
  scene.add(zone, zoneFill);

  // ---- the CCTV camera
  const shell = new THREE.MeshPhysicalMaterial({ color: 0xdfe6f0, metalness: 0.12, roughness: 0.34, clearcoat: 0.7, clearcoatRoughness: 0.2 });
  const dark = new THREE.MeshPhysicalMaterial({ color: 0x0a0f1a, metalness: 0.4, roughness: 0.22, clearcoat: 1 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x8d99ab, metalness: 0.85, roughness: 0.34 });
  const head = new THREE.Group(); head.position.copy(HEAD);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, z = 0, y = 0, parent: THREE.Object3D = head) => { const m = new THREE.Mesh(geo, mat); m.position.set(0, y, z); parent.add(m); return m; };
  const profile = [[0, -0.95], [0.3, -0.95], [0.42, -0.88], [0.46, -0.74], [0.46, 0.74], [0.44, 0.8], [0, 0.8]].map(([r, y]) => new THREE.Vector2(r, y));
  add(new THREE.LatheGeometry(profile, 56).rotateX(Math.PI / 2), shell);
  // Sun shield: a half shell that reaches past the lens
  const shield = new THREE.CylinderGeometry(0.535, 0.535, 2.05, 48, 1, true, -Math.PI * 0.36, Math.PI * 0.72).rotateX(-Math.PI / 2);
  add(shield, new THREE.MeshPhysicalMaterial({ color: 0xf3f6fb, metalness: 0.1, roughness: 0.3, clearcoat: 0.8, side: THREE.DoubleSide }), 0.16, 0.01);
  add(new THREE.CylinderGeometry(0.415, 0.415, 0.05, 48).rotateX(Math.PI / 2), dark, 0.81);
  add(new THREE.TorusGeometry(0.425, 0.022, 12, 56), metal, 0.83);
  add(new THREE.TorusGeometry(0.2, 0.032, 16, 48), metal, 0.845);
  const iris = add(new THREE.TorusGeometry(0.15, 0.012, 12, 48), new THREE.MeshBasicMaterial({ color: BLUE }), 0.862);
  add(new THREE.SphereGeometry(0.17, 32, 20, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(1, 1, 0.45), new THREE.MeshPhysicalMaterial({ color: 0x10244d, metalness: 0.2, roughness: 0.04, clearcoat: 1, iridescence: 0.7, emissive: 0x16337a, emissiveIntensity: 0.7 }), 0.84);
  const led = new THREE.SphereGeometry(0.021, 10, 8), ledMat = new THREE.MeshStandardMaterial({ color: 0x31405c, roughness: 0.3, emissive: 0x13294f });
  for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2; const m = add(led, ledMat, 0.84); m.position.x = Math.cos(a) * 0.31; m.position.y = Math.sin(a) * 0.31; }
  const status = add(new THREE.SphereGeometry(0.026, 12, 10), new THREE.MeshBasicMaterial({ color: GREEN }), 0.55, -0.45);
  // Mount: ball joint, arm and ceiling plate do not turn with the head
  const mount = new THREE.Group(); mount.position.copy(HEAD);
  add(new THREE.SphereGeometry(0.17, 28, 20), metal, -0.25, 0.6, mount);
  add(new THREE.CylinderGeometry(0.085, 0.085, 1.05, 28), shell, -0.25, 1.1, mount);
  add(new THREE.CylinderGeometry(0.36, 0.4, 0.09, 40), shell, -0.25, 1.62, mount);
  scene.add(head, mount);

  // ---- scanning beam: bright at the lens, gone at the floor
  const beamMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    uniforms: { time: { value: 0 }, tint: { value: new THREE.Color(CYAN) } },
    vertexShader: "varying float d; void main(){ d = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: "varying float d; uniform float time; uniform vec3 tint; void main(){ float w = smoothstep(.035, .0, abs(fract(time * .22) - (1.0 - d))); gl_FragColor = vec4(tint, pow(d, 1.6) * .13 + w * .16 * d); }",
  });
  const REACH = 4.7;
  const beam = add(new THREE.ConeGeometry(1.12, REACH, 56, 1, true).rotateX(-Math.PI / 2), beamMat, 0.86 + REACH / 2);
  const spot = flat(new THREE.RingGeometry(0.93, 0.97, 56), CYAN, 0.7), spotFill = flat(new THREE.CircleGeometry(0.93, 48), CYAN, 0.07);
  scene.add(spot, spotFill);

  // ---- people, and the box AI draws around each
  const cloth = new THREE.MeshStandardMaterial({ color: 0x5f7396, roughness: 0.75 }), white = new THREE.MeshStandardMaterial({ color: 0xdbe3ef, roughness: 0.7 });
  const torso = new THREE.LatheGeometry([[0, 0.58], [0.17, 0.58], [0.175, 0.72], [0.155, 0.88], [0.19, 1.08], [0.205, 1.17], [0.17, 1.25], [0.07, 1.3], [0.06, 1.36], [0, 1.36]].map(([r, y]) => new THREE.Vector2(r, y)), 32);
  const people = PEOPLE.map((p, i) => {
    const g = new THREE.Group(); g.position.copy(p.at); g.rotation.y = [0.7, -0.4, -0.9][i]!;
    add(torso, p.alert ? cloth : white, 0, 0, g).scale.set(1.12, 1, 0.7);
    if (!p.alert) { add(new THREE.CylinderGeometry(0.15, 0.118, 0.17, 24), white, 0, 1.6, g); add(new THREE.CylinderGeometry(0.121, 0.121, 0.045, 24), white, 0, 1.51, g); } // kitchen staff wear a hat
    add(new THREE.SphereGeometry(0.135, 24, 18), new THREE.MeshStandardMaterial({ color: 0xb9c4d6, roughness: 0.6 }), 0, 1.42, g);
    for (const s of [-1, 1]) {
      add(new THREE.CapsuleGeometry(0.075, 0.5, 4, 12), cloth, 0, 0.33, g).position.x = s * 0.1;
      const arm = add(new THREE.CapsuleGeometry(0.05, 0.46, 4, 12), p.alert ? cloth : white, 0.1, 0.93, g); arm.position.x = s * 0.265; arm.rotation.set(-0.42, 0, s * 0.1);
    }
    scene.add(g);
    const colour = p.alert ? RED : CYAN;
    const box = new THREE.LineSegments(corners(0.84, 1.86, 0.17), new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity: 0, toneMapped: false }));
    box.position.set(p.at.x, 0.86, p.at.z); scene.add(box);
    return { ...p, box, seen: 0 };
  });

  // ---- other cameras in the network, linked to the main one
  const net = [[-3.6, 2.5, -1.6], [-2.1, 3.9, -2.4], [3.2, 3.7, -2], [4.1, 2.2, -1.1]].map(([x, y, z], i) => {
    const at = new THREE.Vector3(x, y, z), online = i !== 3;
    const n = new THREE.Mesh(new THREE.IcosahedronGeometry(0.1, 1), new THREE.MeshStandardMaterial({ color: online ? 0x2c4f8f : 0x5a3140, emissive: online ? BLUE : RED, emissiveIntensity: 0.55, roughness: 0.4 }));
    n.position.copy(at); scene.add(n);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([at, HEAD]), new THREE.LineBasicMaterial({ color: online ? BLUE : RED, transparent: true, opacity: online ? 0.35 : 0.14 }));
    scene.add(line);
    const pulse = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), new THREE.MeshBasicMaterial({ color: CYAN, toneMapped: false })); pulse.visible = online; scene.add(pulse);
    return { at, pulse, offset: i * 0.31 };
  });

  // ---- dust in the light
  const seeds = Array.from({ length: 90 }, () => [Math.random() * Math.PI * 2, Math.sqrt(Math.random()), Math.random(), Math.random()] as const);
  const dust = new THREE.BufferGeometry(); dust.setAttribute("position", new THREE.BufferAttribute(new Float32Array(seeds.length * 3), 3));
  const points = new THREE.Points(dust, new THREE.PointsMaterial({ color: CYAN, size: 0.024, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
  points.position.z = 0.86; points.frustumCulled = false; head.add(points);

  // Where the head must point to look at each person; the sweep stops at each in turn.
  const aim = PEOPLE.map((p) => { const d = p.at.clone().setY(0.75).sub(HEAD); return { yaw: Math.atan2(d.x, d.z), pitch: Math.atan2(-d.y, Math.hypot(d.x, d.z)) }; });
  const order = [0, 1, 2, 1], STEP = 3.1, MOVE = 1.35;
  const ease = (x: number) => x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
  const v = new THREE.Vector3();

  function update(t: number, dt: number) {
    const k = Math.floor(t / STEP), from = aim[order[(k + order.length - 1) % order.length]!]!, target = order[k % order.length]!, to = aim[target]!;
    const p = Math.min(1, (t % STEP) / MOVE), e = ease(p);
    head.rotation.set(from.pitch + (to.pitch - from.pitch) * e, from.yaw + (to.yaw - from.yaw) * e, 0, "YXZ");
    beamMat.uniforms.time!.value = t;
    head.updateMatrixWorld();
    // Where the middle of the beam meets the floor
    v.set(0, 0, 1).applyQuaternion(head.quaternion); const far = -HEAD.y / v.y;
    spot.position.set(HEAD.x + v.x * far * 0.93, 0.014, HEAD.z + v.z * far * 0.93); spotFill.position.copy(spot.position);
    people.forEach((q, i) => {
      const on = i === target && p > 0.8;
      q.seen = THREE.MathUtils.clamp(q.seen + (on ? dt * 5 : -dt * 2.4), 0, 1);
      (q.box.material as THREE.LineBasicMaterial).opacity = q.seen; q.box.scale.setScalar(1.25 - 0.25 * ease(q.seen)); q.box.lookAt(eye.position.x, q.box.position.y, eye.position.z);
    });
    const danger = people[2]!.seen;
    (zoneFill.material as THREE.MeshBasicMaterial).opacity = 0.08 + danger * (0.16 + 0.08 * Math.sin(t * 7));
    (iris.material as THREE.MeshBasicMaterial).color.setHex(danger > 0.5 ? RED : BLUE); (beamMat.uniforms.tint!.value as THREE.Color).setHex(danger > 0.5 ? RED : CYAN);
    (status.material as THREE.MeshBasicMaterial).color.setHex(Math.sin(t * 4) > -0.6 ? GREEN : 0x0d3b2a);
    for (const n of net) n.pulse.position.lerpVectors(n.at, HEAD, (t * 0.3 + n.offset) % 1);
    const pos = dust.attributes.position as THREE.BufferAttribute;
    seeds.forEach(([a, r, z, s], i) => { const d = ((z + t * 0.02 * (0.4 + s)) % 1) * REACH, w = (d / REACH) * 1.05 * r; pos.setXYZ(i, Math.cos(a + t * 0.12) * w, Math.sin(a + t * 0.12) * w, d); });
    pos.needsUpdate = true;
    const sway = o.still ? 0 : Math.sin(t * 0.16) * 0.45;
    eye.position.set(sway, 2.75, 9.6); eye.lookAt(sway * 0.25, 1.5, 0.4);
  }
  function labels(): SceneLabel[] {
    return people.map((q) => {
      v.set(q.at.x, 1.82, q.at.z).project(eye);
      return { text: q.alert ? "Closed area: alert sent" : "Person detected", x: (v.x * 0.5 + 0.5) * host.clientWidth, y: (0.5 - v.y * 0.5) * host.clientHeight, show: q.seen > 0.6, alert: q.alert };
    });
  }
  const draw = () => { renderer.render(scene, eye); o.onLabels(labels()); };

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    eye.aspect = w / h;
    // Keep the whole room in view on narrow panels.
    eye.fov = Math.min(62, 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(18)) * Math.max(1, 1.22 / eye.aspect))));
    eye.updateProjectionMatrix();
    if (!raf) { update(clock, 0); draw(); }
  }

  let raf = 0, last = 0, clock = o.still ? STEP * 2.9 : 0, visible = true, dead = false, slow = 0;
  if (o.still) people[2]!.seen = 1;
  const FRAME = 1000 / 45;
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    const gap = now - last;
    if (gap < FRAME - 2) return;
    last = now;
    const dt = Math.min(0.05, gap / 1000);
    clock += dt;
    update(clock, dt); draw();
    // Weak graphics: first draw fewer pixels, then stop and keep one still picture.
    if (gap < 1000) slow = gap > 55 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 40) { slow = 0; if (ratio > 0.8) { ratio = Math.max(0.75, ratio / 1.6); renderer.setPixelRatio(ratio); resize(); } else { o.still = true; pause(); } }
  };
  const pause = () => { cancelAnimationFrame(raf); raf = 0; };
  const sync = () => {
    if (dead || o.still) return;
    if (visible && document.visibilityState === "visible") { if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); } } else pause();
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
    env.dispose(); renderer.dispose(); renderer.domElement.remove();
  }
  resize(); beam.renderOrder = 2; sync();
  return stop;
}

function flat(geo: THREE.BufferGeometry, color: number, opacity: number) {
  return new THREE.Mesh(geo.rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false }));
}
/** Only the four corners of a rectangle, the way detection boxes are drawn. */
function corners(w: number, h: number, c: number) {
  const p: number[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) { const X = (x * w) / 2, Y = (y * h) / 2; p.push(X, Y, 0, X - x * c, Y, 0, X, Y, 0, X, Y - y * c, 0); }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
}
