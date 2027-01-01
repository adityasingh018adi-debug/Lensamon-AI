/** A small cut-away kitchen: two cameras watch it, and one person walks into a closed area. Built in code, no model files. */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { FLAME, BLUE, corners, CYAN, figures, flat, RED } from "./parts";
import { openStage, type Options, type SceneLabel } from "./stage";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
/** One round of the story, in seconds. */
const LOOP = 16;

export function startKitchen(host: HTMLElement, o: Options): () => void {
  const { scene, eye, run } = openStage(host, o, true);
  scene.environmentIntensity = 0.5;
  const sun = new THREE.DirectionalLight(0xfff4e6, 2.6); sun.position.set(5, 9, 6); sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024); sun.shadow.radius = 5; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 1, far: 24 });
  const cool = new THREE.DirectionalLight(0xc4d0ff, 0.8); cool.position.set(-6, 4, -5);
  scene.add(sun, cool);

  const metal = (color: number, roughness: number, metalness = 0.85) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const steel = metal(0xc9ccd2, 0.32), steelDark = metal(0x8c9099, 0.42), black = metal(0x1b1c20, 0.45, 0.4);
  const matte = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
  const wall = matte(0x585c66), floor = matte(0x7b756d), base = matte(0x24262b), tile = matte(0x686c77);
  const put = <T extends THREE.Object3D>(m: T, x: number, y: number, z: number, parent: THREE.Object3D = scene) => { m.position.set(x, y, z); parent.add(m); return m; };
  const solid = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent?: THREE.Object3D) => { const m = put(new THREE.Mesh(geo, mat), x, y, z, parent); m.castShadow = m.receiveShadow = true; return m; };
  const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, r = 0.03) => solid(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2.1, h / 2.1, d / 2.1)), mat, x, y, z);

  // ---- room: thick floor and two low walls, open towards the viewer
  box(9.4, 0.42, 7, base, 0, -0.24, 0, 0.12); box(9.1, 0.06, 6.7, floor, 0, -0.01, 0, 0.02);
  box(9.4, 3, 0.2, wall, 0, 1.45, -3.4, 0.05); box(0.2, 3, 7, wall, -4.6, 1.45, 0, 0.05);
  box(8.9, 1.15, 0.04, tile, 0.1, 1.45, -3.28, 0.01);
  const lines = new THREE.GridHelper(1, 1); lines.geometry.dispose();
  const seams: number[] = [];
  for (let x = -4; x <= 4; x += 0.8) seams.push(x, 0.024, -3.3, x, 0.024, 3.3);
  for (let z = -3.2; z <= 3.3; z += 0.8) seams.push(-4.5, 0.024, z, 4.5, 0.024, z);
  lines.geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(seams, 3));
  lines.material = new THREE.LineBasicMaterial({ color: 0x5d5851 }); scene.add(lines);

  // ---- cooking line with hood, pots and burners
  box(3.3, 0.9, 0.85, steel, -1.75, 0.47, -2.8); box(3.3, 0.05, 0.88, black, -1.75, 0.95, -2.79, 0.02);
  for (let i = 0; i < 3; i++) { box(0.98, 0.52, 0.03, steelDark, -2.85 + i * 1.1, 0.44, -2.37); box(0.7, 0.035, 0.05, steel, -2.85 + i * 1.1, 0.75, -2.35); }
  const hood = solid(new THREE.CylinderGeometry(0.72, 1.12, 0.55, 4, 1).rotateY(Math.PI / 4).scale(2.05, 1, 0.72), steel, -1.75, 2.42, -2.8); hood.castShadow = false;
  box(1.2, 0.75, 0.6, steelDark, -1.75, 2.95, -2.95);
  const flames: THREE.Mesh[] = [];
  const pot = (x: number, r: number, h: number) => {
    solid(new THREE.CylinderGeometry(r, r * 0.96, h, 36), steel, x, 1.02 + h / 2, -2.8); solid(new THREE.TorusGeometry(r, 0.014, 8, 36).rotateX(Math.PI / 2), steel, x, 1.02 + h, -2.8);
    solid(new THREE.CylinderGeometry(r * 0.94, r * 0.94, 0.01, 32), matte(0xb06a35), x, 1.0 + h, -2.8);
    flames.push(put(new THREE.Mesh(new THREE.TorusGeometry(r * 0.72, 0.018, 8, 32).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: BLUE, toneMapped: false })), x, 0.995, -2.8));
  };
  pot(-2.8, 0.27, 0.4); pot(-1.85, 0.21, 0.24); pot(-0.8, 0.3, 0.16);
  // Steam
  const puff = new THREE.SphereGeometry(0.09, 12, 10);
  const steam = Array.from({ length: 10 }, (_, i) => put(new THREE.Mesh(puff, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })), i % 2 ? -2.8 : -0.8, 1.4, -2.8));

  // ---- fridge, sink, shelves
  box(1.15, 2.1, 0.85, steel, 0.9, 1.07, -2.82, 0.05); box(0.015, 1.9, 0.02, black, 0.9, 1.07, -2.39, 0.005);
  for (const s of [-1, 1]) box(0.035, 0.6, 0.05, steelDark, 0.9 + s * 0.09, 1.1, -2.36, 0.015);
  box(0.85, 0.88, 2.1, steel, -4.02, 0.46, -0.3); box(0.62, 0.02, 0.8, black, -4.02, 0.91, 0.1, 0.005);
  const tap = solid(new THREE.TorusGeometry(0.16, 0.025, 10, 24, Math.PI), steelDark, -4.18, 1.16, 0.1); solid(new THREE.CylinderGeometry(0.025, 0.025, 0.3, 12), steelDark, -0.16, -0.12, 0, tap);
  for (const y of [1.75, 2.25]) box(0.45, 0.04, 2, steelDark, -4.3, y, -0.3, 0.01);
  const jars = [0xd9b26a, 0xa8553a, 0xe4e6ea, 0x7c8a5a];
  for (let i = 0; i < 8; i++) solid(new THREE.CylinderGeometry(0.085, 0.085, 0.24, 20), matte(jars[i % 4]!), -4.3, i < 4 ? 1.9 : 2.4, -1 + (i % 4) * 0.45);

  // ---- preparation table with food
  const TABLE = V(-0.75, 0, 0.2);
  box(2.7, 0.07, 1, steel, TABLE.x, 0.92, TABLE.z, 0.02); box(2.5, 0.04, 0.85, steelDark, TABLE.x, 0.3, TABLE.z, 0.01);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) solid(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 12), steelDark, TABLE.x + sx * 1.25, 0.46, TABLE.z + sz * 0.42);
  box(0.65, 0.04, 0.4, matte(0xc79a62), TABLE.x - 0.65, 0.98, TABLE.z, 0.015);
  for (let i = 0; i < 5; i++) solid(new THREE.SphereGeometry(0.07, 18, 14), matte(i % 2 ? 0xc6402f : 0x6f9a44), TABLE.x - 0.82 + i * 0.09, 1.05, TABLE.z + (i % 2 ? 0.07 : -0.07));
  for (let i = 0; i < 3; i++) solid(new THREE.CylinderGeometry(0.19, 0.13, 0.12, 28), i === 1 ? steel : matte(0xe4e6ea), TABLE.x + 0.15 + i * 0.44, 1.02, TABLE.z);
  for (let i = 0; i < 3; i++) box(0.45, 0.3, 0.35, matte([0xb98a55, 0xa67945, 0xc79a62][i]!), -3.9 + (i === 2 ? 0.2 : 0), i === 2 ? 0.47 : 0.17, 2.3 + (i === 1 ? 0.45 : i === 2 ? 0.2 : 0), 0.02);

  // ---- closed cold store at the back right, with its marked floor
  const ZONE = V(3.2, 0, -1.6);
  box(1.75, 2.35, 0.35, steelDark, ZONE.x, 1.19, -3.12, 0.05); box(1.35, 2.0, 0.08, steel, ZONE.x, 1.05, -2.92, 0.04);
  solid(new THREE.TorusGeometry(0.13, 0.028, 12, 28), black, ZONE.x + 0.45, 1.1, -2.85);
  const zoneFill = put(flat(new THREE.PlaneGeometry(2, 1.9), RED, 0.16), ZONE.x, 0.032, ZONE.z);
  const e = 0.045;
  const edges = [[2, e, 0, 0.95], [2, e, 0, -0.95], [e, 1.9, 1, 0], [e, 1.9, -1, 0]].map(([w, d, x, z]) => put(flat(new THREE.PlaneGeometry(w!, d!), RED, 0.9), ZONE.x + x!, 0.034, ZONE.z + z!));

  // ---- wall cameras: each has a head that turns, and a beam
  const shell = new THREE.MeshPhysicalMaterial({ color: 0xf0f2f5, metalness: 0.1, roughness: 0.3, clearcoat: 0.8 });
  const cams = [V(-4.3, 2.72, -3.1), V(4.35, 2.72, -3.1)].map((at) => {
    const head = put(new THREE.Group(), at.x, at.y, at.z), REACH = 3.4;
    solid(new THREE.CapsuleGeometry(0.14, 0.34, 6, 24).rotateX(Math.PI / 2), shell, 0, 0, 0, head); solid(new THREE.CylinderGeometry(0.115, 0.115, 0.05, 28).rotateX(Math.PI / 2), black, 0, 0, 0.3, head);
    const iris = put(new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.014, 10, 28), new THREE.MeshBasicMaterial({ color: FLAME, toneMapped: false })), 0, 0, 0.33, head);
    solid(new THREE.CylinderGeometry(0.035, 0.035, 0.3, 12), steelDark, at.x, at.y + 0.2, at.z);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { tint: { value: new THREE.Color(CYAN) } },
      vertexShader: "varying float d; void main(){ d = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: "varying float d; uniform vec3 tint; void main(){ gl_FragColor = vec4(tint, pow(d, 1.7) * .3); }",
    });
    put(new THREE.Mesh(new THREE.ConeGeometry(0.85, REACH, 48, 1, true).rotateX(-Math.PI / 2), mat), 0, 0, 0.32 + REACH / 2, head).renderOrder = 3;
    return { head, iris, mat, look: V(0, 0.8, 0) };
  });

  // ---- people
  const figure = figures();
  const person = (staff: boolean) => { const g = figure(staff); g.scale.setScalar(1.12); g.traverse((x) => { x.castShadow = true; }); scene.add(g); return g; };
  const people = [
    { text: "Person detected", body: person(true), alert: false }, { text: "Person detected", body: person(true), alert: false }, { text: "Closed area: alert sent", body: person(false), alert: true },
  ].map((p) => {
    const frame = new THREE.LineSegments(corners(0.92, 2.1, 0.2), new THREE.LineBasicMaterial({ color: p.alert ? RED : CYAN, transparent: true, toneMapped: false, depthTest: false }));
    frame.renderOrder = 5; scene.add(frame);
    return { ...p, frame, seen: 1 };
  });
  const ease = (x: number) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
  const WAY = [V(3.3, 0, 3.0), V(3.0, 0, 0.9), V(3.2, 0, -1.5)];
  const v = V(0, 0, 0);
  /** Walks a body between two points and swings it a little with each step. */
  const walk = (g: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, k: number, face: number, t: number) => {
    g.position.lerpVectors(a, b, ease(k)); const moving = k > 0.02 && k < 0.98;
    g.position.y = 0.02 + (moving ? Math.abs(Math.sin(t * 7)) * 0.035 : 0); g.rotation.z = moving ? Math.sin(t * 7) * 0.03 : 0;
    g.rotation.y = moving ? Math.atan2(b.x - a.x, b.z - a.z) : face;
  };

  // Pointer moves the view slightly; touch and reduced motion do not.
  let px = 0, py = 0, sx = 0, sy = 0;
  const move = (ev: PointerEvent) => { if (ev.pointerType === "mouse") { px = ev.clientX / innerWidth - 0.5; py = ev.clientY / innerHeight - 0.5; } };
  if (!o.still) addEventListener("pointermove", move, { passive: true });

  function update(t: number, dt: number) {
    const s = t % LOOP;
    const [cook, prep, guest] = people as [typeof people[0], typeof people[0], typeof people[0]];
    cook.body.position.set(-1.9 + Math.sin(t * 0.5) * 0.12, 0.02, -1.95); cook.body.rotation.y = Math.PI + Math.sin(t * 0.7) * 0.18;
    const A = V(-0.9, 0, 1.15), B = V(-3.1, 0, 0.9);
    if (s < 8) walk(prep.body, A, B, (s - 3) / 2.4, s < 4 ? Math.PI : -Math.PI / 2, t); else walk(prep.body, B, A, (s - 10) / 2.4, s < 11 ? -Math.PI / 2 : Math.PI, t);
    if (s < 5.5) walk(guest.body, WAY[0]!, WAY[1]!, (s - 1.5) / 2.2, Math.PI, t); else if (s < 12) walk(guest.body, WAY[1]!, WAY[2]!, (s - 6) / 2, Math.PI, t); else walk(guest.body, WAY[2]!, WAY[0]!, (s - 12.4) / 3, Math.PI, t);
    const inZone = guest.body.position.z < ZONE.z + 1.1;
    people.forEach((p) => {
      p.seen = THREE.MathUtils.clamp(p.seen + (p.alert && !inZone ? -dt * 3 : dt * 4), 0, 1);
      if (dt === 0 && p.alert) p.seen = inZone ? 1 : 0;
      p.frame.position.set(p.body.position.x, 1.0, p.body.position.z); p.frame.quaternion.copy(eye.quaternion); (p.frame.material as THREE.LineBasicMaterial).opacity = p.seen;
    });
    const danger = people[2]!.seen, blink = 0.5 + 0.5 * Math.sin(t * 6);
    (zoneFill.material as THREE.MeshBasicMaterial).opacity = 0.14 + danger * (0.16 + 0.14 * blink);
    for (const x of edges) (x.material as THREE.MeshBasicMaterial).opacity = 0.65 + danger * 0.35 * blink;
    cams.forEach((c, i) => {
      v.copy((i ? guest : s < 9 ? prep : cook).body.position).setY(0.9); c.look.lerp(v, dt ? Math.min(1, dt * 2.6) : 1); c.head.lookAt(c.look);
      const hot = i === 1 && danger > 0.5;
      (c.mat.uniforms.tint!.value as THREE.Color).setHex(hot ? RED : CYAN); (c.iris.material as THREE.MeshBasicMaterial).color.setHex(hot ? RED : FLAME);
    });
    flames.forEach((f, i) => f.scale.setScalar(1 + Math.sin(t * 9 + i * 2) * 0.03));
    steam.forEach((m, i) => { const k = (t * 0.22 + i / steam.length) % 1; m.position.y = (i % 2 ? 1.45 : 1.2) + k * 0.85; m.position.x = (i % 2 ? -2.8 : -0.8) + Math.sin(k * 5 + i) * 0.08; m.scale.setScalar(0.6 + k * 1.7); (m.material as THREE.MeshBasicMaterial).opacity = 0.1 * Math.sin(k * Math.PI); });
    sx += (px - sx) * Math.min(1, dt * 2.5); sy += (py - sy) * Math.min(1, dt * 2.5);
    const a = 0.62 + sx * 0.28 + (o.still ? 0 : Math.sin(t * 0.12) * 0.05);
    eye.position.set(Math.sin(a) * 15.5, 9.2 - sy * 1.6, Math.cos(a) * 15.5); eye.lookAt(0, 0.75, -0.1);
  }
  const labels = (): SceneLabel[] => people.map((p) => {
    v.set(p.body.position.x, 2.05, p.body.position.z).project(eye);
    return { text: p.text, x: (v.x * 0.5 + 0.5) * host.clientWidth, y: (0.5 - v.y * 0.5) * host.clientHeight, show: p.seen > 0.6, alert: p.alert };
  });
  const stop = run({ update, labels, fov: 27, fit: 1.7, stillAt: 9 });
  return () => { removeEventListener("pointermove", move); stop(); };
}
