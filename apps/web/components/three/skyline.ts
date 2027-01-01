/** Every client as a tower: the glass is the cameras in the plan, the solid part is the cameras in use. */
import * as THREE from "three";
import { BLUE, CYAN, flat, GREEN, materials, pointer, RED, type Actions } from "./parts";
import { openStage, type Options, type SceneLabel } from "./stage";

export type Tower = { id: string; name: string; used: number; limit: number; state: "active" | "trial" | "ending" | "ended" };
const COLOUR = { active: GREEN, trial: BLUE, ending: 0xf5b13d, ended: RED } as const;

export function startSkyline(host: HTMLElement, o: Options, towers: Tower[], actions: Actions) {
  const { scene, eye, run } = openStage(host, o, true);
  const m = materials();
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(-5, 9, 6); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.radius = 5;
  const c = key.shadow.camera; c.left = c.bottom = -8; c.right = c.top = 8;
  const rim = new THREE.DirectionalLight(BLUE, 2.4); rim.position.set(6, 4, -6);
  scene.add(key, rim);
  const cols = Math.max(3, Math.ceil(Math.sqrt(towers.length * 2.2))), rows = Math.ceil(towers.length / cols), GAP = 1.45;
  const W = cols * GAP + 0.7, D = Math.max(2, rows) * GAP + 0.7;
  const plate = new THREE.Mesh(new THREE.BoxGeometry(W, 0.24, D), m.plate); plate.position.y = -0.12; plate.receiveShadow = true; scene.add(plate);
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(W, 0.24, D)), new THREE.LineBasicMaterial({ color: BLUE, transparent: true, opacity: 0.7 })); edge.position.y = -0.12; scene.add(edge);
  const most = Math.max(4, ...towers.map((t) => Math.max(t.used, t.limit)));
  // Square root, so a 4-camera shop is still visible beside a 200-camera chain.
  const tall = (n: number) => (n ? 0.25 + 2.5 * Math.sqrt(n / most) : 0);
  const SIDE = 0.82, glass = new THREE.MeshPhysicalMaterial({ color: CYAN, transparent: true, opacity: 0.13, roughness: 0.1, metalness: 0, depthWrite: false });
  const v = new THREE.Vector3();
  const all = towers.map((t, i) => {
    const row = Math.floor(i / cols), inRow = row === rows - 1 ? towers.length - row * cols : cols;
    const g = new THREE.Group(); g.position.set(((i % cols) - (inRow - 1) / 2) * GAP, 0, (row - (rows - 1) / 2) * GAP); g.userData.id = t.id; scene.add(g);
    const colour = COLOUR[t.state], limit = tall(Math.max(t.limit, t.used)), used = tall(t.used);
    const foot = flat(new THREE.PlaneGeometry(1.08, 1.08), colour, 0.28); foot.position.y = 0.006; g.add(foot);
    const body = new THREE.Group(); g.add(body);
    if (used) {
      const solid = new THREE.Mesh(new THREE.BoxGeometry(SIDE * 0.86, used, SIDE * 0.86), m.shell); solid.position.y = used / 2; solid.castShadow = solid.receiveShadow = true; body.add(solid);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(SIDE * 0.88, 0.07, SIDE * 0.88), new THREE.MeshBasicMaterial({ color: colour, toneMapped: false })); roof.position.y = used + 0.035; body.add(roof);
      for (let y = 0.24; y < used - 0.08; y += 0.24) { const line = new THREE.Mesh(new THREE.BoxGeometry(SIDE * 0.875, 0.035, SIDE * 0.875), m.dark); line.position.y = y; body.add(line); }
    }
    const shell = new THREE.Mesh(new THREE.BoxGeometry(SIDE, Math.max(0.2, limit), SIDE), glass); shell.position.y = Math.max(0.2, limit) / 2; body.add(shell);
    const wire = new THREE.LineSegments(new THREE.EdgesGeometry(shell.geometry), new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity: 0.75 })); wire.position.copy(shell.position); body.add(wire);
    return { ...t, g, body, foot, top: Math.max(0.2, limit, used) + 0.18, grow: 1 };
  });
  let over: string | null = null;
  const stopPointer = pointer(host, eye, all.map((q) => q.g), { onPick: actions.onPick, onHover: (id) => { highlight(id); actions.onHover(id); } });
  const far = Math.max(W, D * 1.7) * 1.04 + 2.6;
  function update(t: number, dt: number) {
    all.forEach((q, i) => {
      const want = q.id === over ? 1.12 : 1; q.grow = dt ? q.grow + (want - q.grow) * Math.min(1, dt * 10) : want;
      const e = o.still ? 1 : 1 - (1 - Math.min(1, Math.max(0, (t - i * 0.07) / 0.9))) ** 3;
      q.body.scale.set(q.grow, Math.max(0.001, e) * q.grow, q.grow);
      (q.foot.material as THREE.MeshBasicMaterial).opacity = q.state === "ended" || q.state === "ending" ? 0.3 + 0.2 * Math.sin(t * 3) : 0.28;
    });
    const a = o.still ? 0.5 : 0.45 + Math.sin(t * 0.13) * 0.4;
    eye.position.set(Math.sin(a) * far, far * 0.56, Math.cos(a) * far); eye.lookAt(0, 0.45, 0);
  }
  const labels = (): SceneLabel[] => all.map((q) => {
    v.set(q.g.position.x, q.top * q.grow, q.g.position.z).project(eye);
    return { text: q.name, x: (v.x * 0.5 + 0.5) * host.clientWidth, y: (0.5 - v.y * 0.5) * host.clientHeight, show: q.id === over, alert: q.state === "ended" };
  });
  const live = run({ update, labels, fov: 30, fit: 1.6, stillAt: 5 });
  function highlight(id: string | null) { over = id; live.redraw(); }
  return { stop: () => { stopPointer(); live(); }, highlight };
}
