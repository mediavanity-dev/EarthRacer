import * as THREE from 'three';

// A wedge rising towards local -z (the way vehicles face), striped along the slope.
export function wedge({ L, W, H }, a, b) {
  const pos = [], col = [];
  const ca = new THREE.Color(a), cb = new THREE.Color(b);
  const tri = (p, q, r, c) => { pos.push(...p, ...q, ...r); for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b); };
  const at = (u, side) => [side * W / 2, H * u, -L * u]; // point on the slope
  const N = 6;
  for (let i = 0; i < N; i++) {
    const u0 = i / N, u1 = (i + 1) / N, c = i % 2 ? cb : ca;
    tri(at(u0, -1), at(u0, 1), at(u1, 1), c); tri(at(u0, -1), at(u1, 1), at(u1, -1), c);
  }
  const g0 = (side, u) => [side * W / 2, 0, -L * u];
  const dark = new THREE.Color('#3b3f45');
  tri(g0(-1, 1), at(1, -1), at(1, 1), dark); tri(g0(-1, 1), at(1, 1), g0(1, 1), dark); // back face
  for (const sd of [-1, 1]) tri(g0(sd, 0), g0(sd, 1), at(1, sd), dark);                  // sides
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}
