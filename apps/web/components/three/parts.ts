/** Pieces shared by the 3D scenes. Colours match the theme: ice for the scan, cobalt for the system, red for an alert. */
import * as THREE from "three";

export const CYAN = 0xa9d4ff, BLUE = 0x5b78ff, RED = 0xf05252, GREEN = 0x22c98b;

/** Returns a maker of simple standing figures. Kitchen staff wear a hat. */
export function figures() {
  const mat = (color: number, roughness: number) => new THREE.MeshStandardMaterial({ color, roughness });
  const cloth = mat(0x6b7180, 0.75), white = mat(0xe4e6ea, 0.7), skin = mat(0xc6cad3, 0.6);
  const torso = new THREE.LatheGeometry([[0, 0.58], [0.17, 0.58], [0.175, 0.72], [0.155, 0.88], [0.19, 1.08], [0.205, 1.17], [0.17, 1.25], [0.07, 1.3], [0.06, 1.36], [0, 1.36]].map(([r, y]) => new THREE.Vector2(r, y)), 32);
  return (staff: boolean) => {
    const g = new THREE.Group(), top = staff ? white : cloth;
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, y = 0) => { const x = new THREE.Mesh(geo, m); x.position.y = y; g.add(x); return x; };
    add(torso, top).scale.set(1.12, 1, 0.7);
    if (staff) { add(new THREE.CylinderGeometry(0.15, 0.118, 0.17, 24), white, 1.6); add(new THREE.CylinderGeometry(0.121, 0.121, 0.045, 24), white, 1.51); }
    add(new THREE.SphereGeometry(0.135, 24, 18), skin, 1.42);
    for (const s of [-1, 1]) {
      add(new THREE.CapsuleGeometry(0.075, 0.5, 4, 12), cloth, 0.33).position.x = s * 0.1;
      const arm = add(new THREE.CapsuleGeometry(0.05, 0.46, 4, 12), top, 0.93); arm.position.x = s * 0.265; arm.position.z = 0.1; arm.rotation.set(-0.42, 0, s * 0.1);
    }
    return g;
  };
}

export function flat(geo: THREE.BufferGeometry, color: number, opacity: number) {
  return new THREE.Mesh(geo.rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false }));
}
/** Only the four corners of a rectangle, the way detection boxes are drawn. */
export function corners(w: number, h: number, c: number) {
  const p: number[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) { const X = (x * w) / 2, Y = (y * h) / 2; p.push(X, Y, 0, X - x * c, Y, 0, X, Y, 0, X, Y - y * c, 0); }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
}
