// Street lamps: one list, used by the scene (poles, heads, light pools on the road,
// pavements and walls) and by the people (who are lit by them and cast shadows).
export const LAMP_H = 4.6;           // head height above the road
export const LAMP_COLOR = [0.62, 0.72, 0.92];
// [pole x, z]; the head hangs 0.7 m out over the road from the pole
const RIGHT = [5.0, 0.9, -8.2, -13.4, -23.4, -28.6];
const LEFT = [3.2, 0.7, -7.6, -12.2, -23.0, -27.8];
export const LAMPS = [
  ...RIGHT.map((z) => ({ px: 5.45, x: 4.75, z, k: 1 })),
  ...LEFT.map((z) => ({ px: -5.45, x: -4.75, z, k: 1 })),
];
