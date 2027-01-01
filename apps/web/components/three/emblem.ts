/** A small 3D object for each kind of page. Built in code; it turns in, rests after a few seconds, and turns again when pointed at. */
import * as THREE from "three";
import { BLUE, figures, GREEN, materials, RED } from "./parts";
import { openStage, type Options } from "./stage";

export type EmblemKind = "eye" | "camera" | "bell" | "chip" | "tasks" | "hat" | "chart" | "pin" | "people" | "card" | "gear" | "shield" | "sheets" | "ring" | "towers";

export function startEmblem(host: HTMLElement, o: Options, kind: EmblemKind) {
  const { scene, eye, run } = openStage(host, o);
  scene.environmentIntensity = 0.5;
  const m = materials(), g = new THREE.Group(); scene.add(g);
  const key = new THREE.DirectionalLight(0xffffff, 1.5); key.position.set(-4, 5, 2.5);
  const rim = new THREE.DirectionalLight(BLUE, 4); rim.position.set(4, 1, -3); scene.add(key, rim);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = g) => { const q = new THREE.Mesh(geo, mat); q.position.set(x, y, z); parent.add(q); return q; };
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d), tube = (r: number, h: number, r2 = r) => new THREE.CylinderGeometry(r2, r, h, 48);
  const thick = (s: THREE.Shape, depth: number) => new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 4, curveSegments: 24 }).translate(0, 0, -depth / 2);
  const lathe = (p: number[][]) => new THREE.LatheGeometry(p.map(([r, y]) => new THREE.Vector2(r, y)), 56);
  const light = (color: number) => new THREE.MeshBasicMaterial({ color, toneMapped: false });
  const tick = (x: number, y: number, z: number, k: number) => { const s = new THREE.Shape([[-0.32, 0.02], [-0.1, -0.2], [0.36, 0.28], [0.26, 0.38], [-0.1, 0.01], [-0.22, 0.13]].map(([a, b]) => new THREE.Vector2(a! * k, b! * k))); add(new THREE.ExtrudeGeometry(s, { depth: 0.07, bevelEnabled: false }), m.blue, x, y, z); };

  const BUILD: Record<EmblemKind, () => void> = {
    eye() { add(new THREE.SphereGeometry(0.68, 48, 32), m.dark); add(new THREE.TorusGeometry(0.92, 0.11, 20, 72), m.shell); add(new THREE.TorusGeometry(0.34, 0.05, 14, 56), m.glow, 0, 0, 0.6); add(new THREE.SphereGeometry(0.14, 24, 16), m.blue, 0, 0, 0.62); },
    camera() {
      const h = new THREE.Group(); h.position.y = -0.12; h.rotation.x = 0.2; g.add(h);
      add(tube(0.44, 1.5).rotateX(Math.PI / 2), m.shell, 0, 0, 0, h); add(tube(0.37, 0.06).rotateX(Math.PI / 2), m.dark, 0, 0, 0.76, h); add(new THREE.TorusGeometry(0.2, 0.035, 14, 48), m.glow, 0, 0, 0.8, h);
      add(new THREE.SphereGeometry(0.15, 24, 16), m.blue, 0, 0, 0.74, h); add(tube(0.09, 0.6), m.steel, 0, 0.68, -0.25); add(tube(0.36, 0.1), m.shell, 0, 1, -0.25);
    },
    bell() { add(lathe([[0, 0.78], [0.16, 0.76], [0.38, 0.62], [0.5, 0.3], [0.56, -0.2], [0.68, -0.44], [0.82, -0.58], [0.8, -0.66], [0, -0.66]]), m.shell); add(new THREE.TorusGeometry(0.7, 0.05, 14, 56).rotateX(Math.PI / 2), m.blue, 0, -0.48); add(new THREE.TorusGeometry(0.15, 0.05, 12, 32), m.steel, 0, 0.9); add(new THREE.SphereGeometry(0.19, 24, 16), m.steel, 0, -0.76); add(new THREE.SphereGeometry(0.2, 24, 16), light(RED), 0.6, 0.62, 0.25); },
    chip() { g.rotation.x = 0.5; add(box(1.35, 1.35, 0.22), m.steel); add(box(0.8, 0.8, 0.14), m.shell, 0, 0, 0.17); add(box(0.4, 0.4, 0.06), m.blue, 0, 0, 0.26); for (let i = 0; i < 4; i++) for (const s of [-1, 1]) { const p = (i - 1.5) * 0.32; add(box(0.1, 0.3, 0.07), m.steel, p, s * 0.8); add(box(0.3, 0.1, 0.07), m.steel, s * 0.8, p); } },
    tasks() { add(box(1.3, 1.7, 0.14), m.shell, 0, -0.05); add(box(0.62, 0.24, 0.2), m.steel, 0, 0.82, 0.03); for (const y of [0.35, -0.02]) add(box(0.78, 0.09, 0.04), m.plate, 0, y, 0.09); tick(0, -0.5, 0.08, 0.9); },
    hat() { add(tube(0.56, 0.55, 0.6), m.shell, 0, -0.5); add(tube(0.585, 0.13, 0.595), m.blue, 0, -0.62); add(new THREE.SphereGeometry(0.52, 32, 24), m.shell, 0, 0.25); for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; add(new THREE.SphereGeometry(0.36, 28, 20), m.shell, Math.cos(a) * 0.5, 0.06, Math.sin(a) * 0.5); } },
    chart() { add(box(1.9, 0.12, 0.7), m.plate, 0, -0.8); [0.55, 0.95, 0.75, 1.4].forEach((h, i) => add(box(0.32, h, 0.4), i === 3 ? m.blue : m.shell, (i - 1.5) * 0.44, -0.74 + h / 2)); },
    pin() { add(lathe([[0, -0.95], [0.12, -0.7], [0.5, -0.05], [0.62, 0.3], [0.52, 0.64], [0.28, 0.86], [0, 0.92]]), m.blue); add(new THREE.SphereGeometry(0.3, 32, 24), m.shell, 0, 0.32, 0.42); add(new THREE.TorusGeometry(0.55, 0.045, 12, 56).rotateX(Math.PI / 2), m.steel, 0, -0.9); },
    people() { const f = figures(); [[-0.42, 0, true], [0.42, 0.1, false]].forEach(([x, z, staff]) => { const p = f(staff as boolean); p.scale.setScalar(1.15); p.position.set(x as number, -1, z as number); g.add(p); }); add(tube(1, 0.1), m.plate, 0, -1.02); },
    card() { g.rotation.x = 0.15; add(box(1.8, 1.14, 0.09), m.shell); add(box(1.8, 0.24, 0.1), m.dark, 0, 0.28); add(box(0.42, 0.13, 0.11), m.blue, -0.56, -0.28); add(tube(0.4, 0.13).rotateX(Math.PI / 2), m.steel, 0.66, -0.5, 0.2); add(new THREE.TorusGeometry(0.3, 0.03, 10, 48), m.blue, 0.66, -0.5, 0.27); },
    gear() { const s = new THREE.Shape(), N = 9; for (let i = 0; i < N; i++) [[0, 0.68], [0.16, 0.68], [0.24, 0.92], [0.5, 0.92], [0.58, 0.68]].forEach(([d, r], j) => { const a = ((i + d!) / N) * Math.PI * 2; s[i || j ? "lineTo" : "moveTo"](Math.cos(a) * r!, Math.sin(a) * r!); }); s.closePath(); s.holes.push(new THREE.Path().absarc(0, 0, 0.3, 0, Math.PI * 2, true)); add(thick(s, 0.3), m.shell); add(new THREE.TorusGeometry(0.34, 0.055, 14, 48), m.blue, 0, 0, 0.19); },
    shield() { const s = new THREE.Shape(); s.moveTo(0, 0.95); s.quadraticCurveTo(0.4, 0.72, 0.8, 0.7); s.quadraticCurveTo(0.86, -0.45, 0, -0.98); s.quadraticCurveTo(-0.86, -0.45, -0.8, 0.7); s.quadraticCurveTo(-0.4, 0.72, 0, 0.95); add(thick(s, 0.22), m.shell); tick(0, -0.04, 0.15, 1.15); },
    sheets() { g.rotation.x = 0.35; [-0.34, 0, 0.34].forEach((y, i) => { const p = add(box(1.35, 0.1, 1.1), i === 2 ? m.shell : m.steel, 0, y, 0); p.rotation.y = (i - 1) * 0.16; }); for (const z of [-0.25, 0, 0.25]) add(box(0.8, 0.03, 0.07), m.blue, 0, 0.41, z).rotation.y = 0.16; },
    ring() { for (let i = 0; i < 8; i++) { const q = add(new THREE.TorusGeometry(0.68, 0.25, 20, 24, Math.PI / 4), i % 2 ? m.blue : m.shell); q.rotation.z = (i * Math.PI) / 4; } },
    towers() { add(box(1.9, 0.12, 1.1), m.plate, 0, -0.85); ([[-0.55, 1.05, GREEN], [0.02, 1.6, BLUE], [0.58, 0.75, GREEN]] as const).forEach(([x, h, colour]) => { add(box(0.44, h, 0.5), m.shell, x, -0.79 + h / 2); for (let y = 0.2; y < h; y += 0.24) add(box(0.45, 0.05, 0.51), m.dark, x, -0.79 + y); add(box(0.45, 0.06, 0.51), light(colour), x, -0.76 + h); }); },
  };
  BUILD[kind]();
  const tilt = g.rotation.x;
  const live = run({
    fov: 30, fit: 1, stillAt: 3, rest: 7, labels: () => [],
    update(t) {
      const e = 1 - (1 - Math.min(1, t / 1.3)) ** 4;
      g.rotation.set(tilt + Math.sin(t * 0.9) * 0.05, -0.5 - (1 - e) * 4.2 + Math.sin(t * 0.7) * 0.32, 0); g.scale.setScalar(0.5 + e * 0.5); g.position.y = Math.sin(t * 1.3) * 0.04;
      eye.position.set(0, 0.55, 4.9); eye.lookAt(0, 0, 0);
    },
  });
  const wake = () => live.wake();
  host.addEventListener("pointerenter", wake);
  return () => { host.removeEventListener("pointerenter", wake); live(); };
}
