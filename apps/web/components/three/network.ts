/** The company's real cameras in 3D around the AI service. Light runs along a line only while AI is analysing that camera. */
import * as THREE from "three";
import { BLUE, CYAN, flat, GREEN, materials, pointer, RED, type Actions } from "./parts";
import { frame, openStage, type Options, type SceneLabel } from "./stage";

export type NetNode = { id: string; name: string; state: "online" | "unstable" | "offline" | "waiting"; flows: boolean };
const COLOUR = { online: GREEN, unstable: 0xf5b13d, offline: RED, waiting: 0x8b90a0 } as const;
const HUB = new THREE.Vector3(0, 0.62, 0);

export function startNetwork(host: HTMLElement, o: Options, nodes: NetNode[], actions: Actions) {
  const { scene, eye, run } = openStage(host, o, true);
  const m = materials();
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(-4, 8, 5); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.radius = 5;
  const c = key.shadow.camera; c.left = -6; c.right = 6; c.top = 6; c.bottom = -6;
  const rim = new THREE.DirectionalLight(BLUE, 2.6); rim.position.set(5, 3, -5);
  scene.add(key, rim);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = scene) => {
    const q = new THREE.Mesh(geo, mat); q.position.set(x, y, z); q.castShadow = q.receiveShadow = true; parent.add(q); return q;
  };

  // ---- the plate everything stands on
  add(new THREE.CylinderGeometry(4.5, 4.62, 0.24, 96), m.plate, 0, -0.12);
  add(new THREE.TorusGeometry(4.5, 0.022, 8, 128).rotateX(Math.PI / 2), m.blue, 0, 0.002).castShadow = false;
  for (const r of [1.5, 2.55, 3.6]) { const ring = flat(new THREE.RingGeometry(r, r + 0.014, 96), 0x7f8699, 0.5); ring.position.y = 0.006; scene.add(ring); }

  // ---- the AI service in the middle
  add(new THREE.CylinderGeometry(0.78, 0.9, 0.2, 56), m.dark, 0, 0.1);
  add(new THREE.CylinderGeometry(0.56, 0.66, 0.18, 56), m.shell, 0, 0.29);
  const lens = new THREE.Group(); lens.position.copy(HUB).setY(0.95); scene.add(lens);
  add(new THREE.SphereGeometry(0.34, 40, 28), m.dark, 0, 0, 0, lens);
  add(new THREE.TorusGeometry(0.43, 0.035, 14, 64), m.shell, 0, 0, 0, lens);
  const iris = add(new THREE.TorusGeometry(0.15, 0.022, 12, 48), m.glow, 0, 0, 0.31, lens); iris.castShadow = false;
  const halo = flat(new THREE.RingGeometry(0.95, 0.99, 72), CYAN, 0.5); halo.position.y = 0.012; scene.add(halo);

  // ---- one camera on a post per real camera
  const outer = nodes.length > 10 ? Math.ceil(nodes.length * 0.62) : nodes.length;
  const pulseGeo = new THREE.SphereGeometry(0.05, 12, 8), v = new THREE.Vector3();
  const cams = nodes.map((n, i) => {
    const inner = i >= outer, count = inner ? nodes.length - outer : outer, k = inner ? i - outer : i;
    const a = (k / count) * Math.PI * 2 + Math.PI / 2 + (inner ? Math.PI / outer : 0), r = inner ? 2.3 : 3.72, colour = COLOUR[n.state];
    const g = new THREE.Group(); g.position.set(Math.cos(a) * r, 0, Math.sin(a) * r); g.rotation.y = -a + Math.PI / 2; g.userData.id = n.id; scene.add(g);
    const H = inner ? 0.72 : 0.9;
    add(new THREE.CylinderGeometry(0.19, 0.23, 0.07, 32), m.dark, 0, 0.035, 0, g);
    add(new THREE.CylinderGeometry(0.032, 0.032, H, 14), m.steel, 0, H / 2, 0, g);
    const head = new THREE.Group(); head.position.y = H + 0.06; head.rotation.x = 0.32; g.add(head);
    add(new THREE.CylinderGeometry(0.15, 0.13, 0.46, 32).rotateX(Math.PI / 2), m.shell, 0, 0, 0, head);
    add(new THREE.CylinderGeometry(0.118, 0.118, 0.03, 32).rotateX(Math.PI / 2), m.dark, 0, 0, 0.24, head);
    add(new THREE.SphereGeometry(0.06, 18, 12), m.glow, 0, 0, 0.235, head).castShadow = false;
    const band = new THREE.MeshBasicMaterial({ color: colour, toneMapped: false });
    add(new THREE.TorusGeometry(0.147, 0.02, 10, 40), band, 0, 0, -0.1, head).castShadow = false;
    // An invisible ball makes small cameras easy to hit with a finger.
    const reach = add(new THREE.SphereGeometry(0.44, 10, 8), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), 0, H * 0.7, 0, g); reach.castShadow = reach.receiveShadow = false;
    const floor = flat(new THREE.RingGeometry(0.29, 0.325, 48), colour, 0.9); floor.position.y = 0.01; g.add(floor);
    const top = new THREE.Vector3(g.position.x, H * 0.72, g.position.z), curve = new THREE.QuadraticBezierCurve3(top, top.clone().lerp(HUB, 0.5).setY(1.25), HUB);
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(28)), new THREE.LineBasicMaterial({ color: n.flows ? CYAN : colour, transparent: true, opacity: n.flows ? 0.5 : 0.22 })));
    const pulses = n.flows ? [0, 0.5].map((d) => { const p = new THREE.Mesh(pulseGeo, m.glow); scene.add(p); return { p, d }; }) : [];
    return { ...n, g, head, floor, curve, pulses, top: H + 0.42, grow: 1 };
  });

  const edges = Array.from({ length: 32 }, (_, i) => new THREE.Vector3(Math.cos((i / 16) * Math.PI) * 4.64, -0.24, Math.sin((i / 16) * Math.PI) * 4.64));
  for (const q of cams) edges.push(new THREE.Vector3(q.g.position.x, q.top + 0.1, q.g.position.z));
  edges.push(new THREE.Vector3(0, 1.45, 0));
  let over: string | null = null;
  const stopPointer = pointer(host, eye, cams.map((q) => q.g), { onPick: actions.onPick, onHover: (id) => { highlight(id); actions.onHover(id); } });
  function update(t: number, dt: number) {
    lens.rotation.y = Math.sin(t * 0.5) * 0.9; lens.position.y = 0.95 + Math.sin(t * 1.1) * 0.035;
    halo.scale.setScalar(1 + ((t * 0.35) % 1) * 2.6); (halo.material as THREE.MeshBasicMaterial).opacity = 0.34 * (1 - ((t * 0.35) % 1));
    cams.forEach((q, i) => {
      const want = q.id === over ? 1.28 : 1;
      q.grow = dt ? q.grow + (want - q.grow) * Math.min(1, dt * 10) : want; q.g.scale.setScalar(q.grow);
      // Cameras rise one after another when the page opens, then a working one looks around.
      const rise = o.still ? 1 : Math.min(1, Math.max(0, (t - i * 0.06) / 0.7)), e = 1 - (1 - rise) ** 3; q.g.position.y = -1.5 * (1 - e); q.g.visible = rise > 0;
      if (q.state === "online" || q.state === "unstable") q.head.rotation.y = Math.sin(t * 0.6 + i * 1.7) * 0.5;
      (q.floor.material as THREE.MeshBasicMaterial).opacity = q.state === "offline" ? 0.45 + 0.45 * Math.sin(t * 4) : 0.9;
      for (const { p, d } of q.pulses) q.curve.getPoint((t * 0.32 + d + i * 0.13) % 1, p.position);
    });
    const a = o.still ? 0.25 : Math.sin(t * 0.12) * 0.55;
    frame(eye, edges, a, 0.5);
  }
  function labels(): SceneLabel[] {
    return cams.map((q) => {
      v.set(q.g.position.x, q.top * q.grow, q.g.position.z).project(eye);
      return { text: q.name, x: (v.x * 0.5 + 0.5) * host.clientWidth, y: (0.5 - v.y * 0.5) * host.clientHeight, show: q.id === over, alert: q.state === "offline" };
    });
  }
  const live = run({ update, labels, fov: 30, fit: 0, stillAt: 5 });
  function highlight(id: string | null) { over = id; live.redraw(); }
  return { stop: () => { stopPointer(); live(); }, highlight };
}
