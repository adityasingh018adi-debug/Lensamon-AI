/** From camera to phone in 3D: six stations joined by a track. Things move along a part of the track only while both of its ends work. */
import * as THREE from "three";
import { BLUE, corners, CYAN, figures, flat, GREEN, materials, pointer, RED, type Actions } from "./parts";
import { frame, openStage, type Options, type SceneLabel } from "./stage";

export type FlowKind = "camera" | "pc" | "server" | "ai" | "rules" | "phone";
export type FlowNode = { id: FlowKind; name: string; state: "ok" | "warn" | "stop" | "idle" | "show" };
const COLOUR = { ok: GREEN, warn: 0xf5b13d, stop: RED, idle: 0x8b90a0, show: BLUE } as const;
const works = (n: FlowNode) => n.state === "ok" || n.state === "warn" || n.state === "show";

export function startFlow(host: HTMLElement, o: Options, nodes: FlowNode[], actions: Actions) {
  const { scene, eye, run } = openStage(host, o, true);
  const m = materials();
  const tall = host.clientWidth / Math.max(1, host.clientHeight) < 1.35;
  const key = new THREE.DirectionalLight(0xffffff, 2.3); key.position.set(-5, 9, 6); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.radius = 5;
  const c = key.shadow.camera; c.left = c.bottom = -8; c.right = c.top = 8;
  const rim = new THREE.DirectionalLight(BLUE, 2.8); rim.position.set(5, 3, -6);
  scene.add(key, rim);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = scene) => {
    const q = new THREE.Mesh(geo, mat); q.position.set(x, y, z); q.castShadow = q.receiveShadow = true; parent.add(q); return q;
  };
  const light = (color: number, opacity = 1) => new THREE.MeshBasicMaterial({ color, toneMapped: false, transparent: opacity < 1, opacity });
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

  // One row on wide screens, a snake of three rows on phones.
  const spots = nodes.map((_, i) => tall ? new THREE.Vector3([-1.35, 1.35, 1.35, -1.35, -1.35, 1.35][i]!, 0, [-3.5, -3.5, 0, 0, 3.5, 3.5][i]!)
    : new THREE.Vector3((i - (nodes.length - 1) / 2) * 2.35, 0, i % 2 ? -0.42 : 0.42));

  // ---- what stands on each station; each returns what moves
  const person = figures();
  const build: Record<FlowKind, (g: THREE.Group, on: boolean) => (t: number) => void> = {
    camera(g, on) {
      add(new THREE.CylinderGeometry(0.035, 0.035, 1.05, 14), m.steel, 0, 0.55, 0, g);
      const head = new THREE.Group(); head.position.y = 1.14; head.rotation.x = 0.3; g.add(head);
      add(new THREE.CylinderGeometry(0.2, 0.175, 0.62, 36).rotateX(Math.PI / 2), m.shell, 0, 0, 0, head);
      add(new THREE.CylinderGeometry(0.16, 0.16, 0.04, 36).rotateX(Math.PI / 2), m.dark, 0, 0, 0.32, head);
      add(new THREE.SphereGeometry(0.08, 20, 14), on ? m.glow : m.dark, 0, 0, 0.32, head);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1.05, 40, 1, true).rotateX(-Math.PI / 2), light(CYAN, 0.1)); cone.position.z = 0.9; cone.visible = on; head.add(cone);
      (cone.material as THREE.MeshBasicMaterial).side = THREE.DoubleSide; (cone.material as THREE.MeshBasicMaterial).depthWrite = false;
      return (t) => { if (on) head.rotation.y = Math.sin(t * 0.7) * 0.6; };
    },
    pc(g, on) {
      add(box(0.98, 0.6, 0.06), m.dark, -0.08, 0.72, 0, g); add(box(0.9, 0.52, 0.01), light(on ? 0x24304f : 0x1a1b20), -0.08, 0.72, 0.036, g).castShadow = false;
      add(box(0.07, 0.34, 0.06), m.steel, -0.08, 0.3, -0.02, g); add(box(0.42, 0.03, 0.26), m.steel, -0.08, 0.13, 0, g);
      add(box(0.24, 0.66, 0.5), m.shell, 0.6, 0.45, -0.05, g); const led = add(new THREE.SphereGeometry(0.025, 12, 8), light(on ? GREEN : 0x555862), 0.6, 0.68, 0.21, g);
      // Four camera pictures on its screen.
      const tiles = [0, 1, 2, 3].map((i) => add(box(0.4, 0.22, 0.01), light(on ? BLUE : 0x2b2e37, 0.5), -0.3 + (i % 2) * 0.44, 0.845 - Math.floor(i / 2) * 0.25, 0.044, g));
      return (t) => { if (on) { tiles.forEach((x, i) => { (x.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.3 * Math.sin(t * 1.6 + i * 1.4) ** 2; }); led.visible = Math.sin(t * 5) > -0.6; } };
    },
    server(g, on) {
      const leds: THREE.Mesh[] = [];
      for (let i = 0; i < 4; i++) {
        add(box(0.98, 0.25, 0.72), i % 2 ? m.dark : m.shell, 0, 0.25 + i * 0.3, 0, g);
        for (let k = 0; k < 3; k++) leds.push(add(box(0.055, 0.055, 0.01), light(on ? (k ? CYAN : GREEN) : 0x555862), 0.24 + k * 0.1, 0.25 + i * 0.3, 0.365, g));
        add(box(0.42, 0.03, 0.01), m.steel, -0.2, 0.25 + i * 0.3, 0.365, g);
      }
      return (t) => { if (on) leds.forEach((x, i) => { x.visible = Math.sin(t * (3 + (i % 5)) + i * 2.1) > -0.45; }); };
    },
    ai(g, on) {
      const p = person(true); p.scale.setScalar(0.72); p.position.y = 0.1; g.add(p);
      p.traverse((x) => { x.castShadow = true; });
      const mark = new THREE.LineSegments(corners(0.7, 1.34, 0.17), new THREE.LineBasicMaterial({ color: on ? GREEN : 0x6c7180, toneMapped: false })); mark.position.set(0, 0.74, 0.22); g.add(mark);
      const scan = add(box(0.68, 0.014, 0.014), light(CYAN), 0, 0.5, 0.24, g); scan.castShadow = false; scan.visible = on;
      const ring = new THREE.Group(); ring.position.y = 1.72; g.add(ring);
      add(new THREE.TorusGeometry(0.24, 0.034, 14, 56), m.shell, 0, 0, 0, ring); add(new THREE.SphereGeometry(0.15, 28, 20), m.dark, 0, 0, 0, ring);
      add(new THREE.TorusGeometry(0.075, 0.016, 10, 36), on ? m.glow : m.steel, 0, 0, 0.13, ring);
      return (t) => { if (on) { scan.position.y = 0.74 + Math.sin(t * 1.7) * 0.6; ring.rotation.y = Math.sin(t * 0.9) * 0.7; ring.position.y = 1.72 + Math.sin(t * 1.3) * 0.03; } };
    },
    rules(g, on) {
      const b = new THREE.Group(); b.position.y = 0.72; b.rotation.x = -0.16; g.add(b);
      add(box(0.94, 1.1, 0.07), m.shell, 0, 0, 0, b); add(box(0.82, 0.98, 0.02), m.dark, 0, 0, 0.04, b);
      const knobs = [0, 1, 2].map((i) => {
        add(box(0.34, 0.035, 0.012), m.steel, -0.19, 0.28 - i * 0.28, 0.056, b);
        add(new THREE.CapsuleGeometry(0.06, 0.13, 6, 16).rotateZ(Math.PI / 2), on ? m.blue : m.steel, 0.2, 0.28 - i * 0.28, 0.06, b);
        return add(new THREE.SphereGeometry(0.056, 18, 12), m.shell, on ? 0.27 : 0.13, 0.28 - i * 0.28, 0.1, b);
      });
      return (t) => { if (on) knobs.forEach((k, i) => { k.scale.setScalar(1 + 0.16 * Math.max(0, Math.sin(t * 1.5 - i * 0.9))); }); };
    },
    phone(g, on) {
      const p = new THREE.Group(); p.position.y = 0.8; p.rotation.set(-0.14, -0.22, 0); g.add(p);
      add(box(0.62, 1.22, 0.07), m.shell, 0, 0, 0, p); add(box(0.55, 1.13, 0.02), m.dark, 0, 0, 0.032, p);
      const card = new THREE.Group(); card.position.set(0, 0.24, 0.09); p.add(card);
      add(box(0.47, 0.24, 0.02), on ? light(RED) : m.steel, 0, 0, 0, card); add(box(0.24, 0.026, 0.01), m.shell, 0.06, 0.045, 0.014, card); add(box(0.24, 0.026, 0.01), m.shell, 0.06, -0.035, 0.014, card);
      add(new THREE.SphereGeometry(0.036, 14, 10), m.shell, -0.155, 0.005, 0.014, card);
      for (const y of [-0.05, -0.2, -0.35]) add(box(0.47, 0.1, 0.01), m.plate, 0, y, 0.046, p);
      return (t) => { if (on) { const k = (t % 3.2) / 3.2, pop = k < 0.12 ? k / 0.12 : 1; card.scale.setScalar(0.7 + 0.3 * pop); card.position.z = 0.09 + 0.12 * pop * (1 - Math.min(1, k * 1.4)); p.rotation.z = k < 0.16 ? Math.sin(k * 130) * 0.03 : 0; } };
    },
  };

  const stations = nodes.map((n, i) => {
    const g = new THREE.Group(); g.position.copy(spots[i]!); g.userData.id = n.id; scene.add(g);
    add(new THREE.CylinderGeometry(0.92, 0.98, 0.14, 64), m.plate, 0, -0.01, 0, g); add(new THREE.CylinderGeometry(0.8, 0.84, 0.06, 64), m.dark, 0, 0.08, 0, g);
    const ring = add(new THREE.TorusGeometry(0.9, 0.022, 10, 80).rotateX(Math.PI / 2), light(COLOUR[n.state]), 0, 0.07, 0, g); ring.castShadow = false;
    const halo = flat(new THREE.RingGeometry(0.98, 1.02, 64), COLOUR[n.state], 0.4); halo.position.y = -0.06; g.add(halo);
    const body = new THREE.Group(); body.position.y = 0.06; g.add(body);
    // An invisible block makes each station easy to hit with a finger.
    const reach = add(new THREE.CylinderGeometry(0.95, 0.95, 2, 12), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), 0, 0.95, 0, g); reach.castShadow = reach.receiveShadow = false;
    return { ...n, g, halo, move: build[n.id](body, works(n)), grow: 1, top: n.id === "ai" ? 2.05 : n.id === "phone" || n.id === "camera" || n.id === "server" ? 1.55 : 1.45 };
  });

  // ---- the track, and what travels on it: pictures, then a found person, then an alert
  const links = stations.slice(1).map((b, i) => {
    const a = stations[i]!, dir = b.g.position.clone().sub(a.g.position).normalize();
    const from = a.g.position.clone().addScaledVector(dir, 0.94).setY(0.05), to = b.g.position.clone().addScaledVector(dir, -0.94).setY(0.05);
    const curve = new THREE.LineCurve3(from, to), on = works(a) && works(b);
    const track = add(new THREE.TubeGeometry(curve, 1, 0.055, 12), on ? m.blue : m.steel); track.castShadow = false;
    const goods = !on ? [] : [0, 0.5].map((d) => {
      const x = new THREE.Group(); scene.add(x);
      if (i < 3) { add(box(0.3, 0.2, 0.025), m.shell, 0, 0, 0, x); add(box(0.25, 0.15, 0.01), light(BLUE), 0, 0, 0.014, x); add(box(0.25, 0.15, 0.01), light(BLUE), 0, 0, -0.014, x); }
      else if (i === 3) { x.add(new THREE.LineSegments(corners(0.2, 0.3, 0.07), new THREE.LineBasicMaterial({ color: GREEN, toneMapped: false }))); add(new THREE.CapsuleGeometry(0.04, 0.09, 4, 10), m.shell, 0, -0.02, 0, x); add(new THREE.SphereGeometry(0.035, 12, 8), m.shell, 0, 0.09, 0, x); }
      else add(new THREE.SphereGeometry(0.085, 20, 14), light(RED), 0, 0, 0, x);
      return { x, d };
    });
    return { from: a.g.position.clone().addScaledVector(dir, 0.6), to: b.g.position.clone().addScaledVector(dir, -0.6), goods, track, i };
  });

  const edges = stations.flatMap((s) => [-1, 1].flatMap((k) => [new THREE.Vector3(s.g.position.x + k, -0.08, s.g.position.z + 1), new THREE.Vector3(s.g.position.x + k * 0.5, s.top + 0.35, s.g.position.z)]));
  let over: string | null = null;
  const v = new THREE.Vector3();
  const stopPointer = pointer(host, eye, stations.map((s) => s.g), { onPick: actions.onPick, onHover: (id) => { highlight(id); actions.onHover(id); } });
  function update(t: number, dt: number) {
    stations.forEach((s, i) => {
      const want = s.id === over ? 1.1 : 1; s.grow = dt ? s.grow + (want - s.grow) * Math.min(1, dt * 10) : want; s.g.scale.setScalar(s.grow);
      const rise = o.still ? 1 : Math.min(1, Math.max(0, (t - i * 0.16) / 0.8)), e = 1 - (1 - rise) ** 3; s.g.position.y = -2.2 * (1 - e); s.g.visible = rise > 0;
      (s.halo.material as THREE.MeshBasicMaterial).opacity = s.state === "stop" ? 0.3 + 0.6 * Math.abs(Math.sin(t * 2.4)) : 0.35;
      s.move(t + i);
    });
    for (const l of links) l.track.visible = o.still || t > 0.75 + l.i * 0.16;
    for (const l of links) for (const { x, d } of l.goods) {
      const k = (t * 0.34 + d + l.i * 0.17) % 1;
      x.position.lerpVectors(l.from, l.to, k).setY(0.3 + Math.sin(k * Math.PI) * 0.34);
      x.scale.setScalar(Math.min(1, Math.sin(k * Math.PI) * 2.6)); x.rotation.y = tall ? 0.2 : Math.sin(t + d * 6) * 0.35;
      x.visible = o.still || t > 0.9 + l.i * 0.16;
    }
    frame(eye, edges, o.still ? 0.12 : Math.sin(t * 0.16) * (tall ? 0.16 : 0.2), tall ? 0.78 : 0.4, 0.04);
  }
  function labels(): SceneLabel[] {
    return stations.map((s, i) => {
      v.set(s.g.position.x, s.g.position.y + s.top * s.grow, s.g.position.z).project(eye);
      return { text: `${i + 1}. ${s.name}`, x: (v.x * 0.5 + 0.5) * host.clientWidth, y: (0.5 - v.y * 0.5) * host.clientHeight, show: s.g.visible, alert: s.state === "stop" };
    });
  }
  const live = run({ update, labels, fov: tall ? 26 : 11, fit: 0, stillAt: 6.4 });
  function highlight(id: string | null) { over = id; live.redraw(); }
  return { stop: () => { stopPointer(); live(); }, highlight };
}
