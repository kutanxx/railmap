// 물(한강·호수·강) 위인지 재기. 물 위를 지나는 선로 구간은 교량이 된다 (game/trackProfile.js).
// 물 모양은 지도 자료에서 읽는다 (mapFeatures.js).
// - 실제 지도: 지도 조각(타일)마다 읽은 물을 계속 기억한다. 예전에는 지금 화면에 불러온 조각의 물만 써서,
//   화면을 옮길 때마다 물이 바뀌어 같은 선로가 교량이 됐다 안 됐다 했다 (한강이 화면 밖일 때 지은 선로는 땅 위 값만 냈다).
//   이제 본 적 있는 물은 화면 밖으로 나가도 잊지 않는다. 한 번도 본 적 없는 곳의 물은 여전히 모른다
//   (그런 곳에 계획만 깐 선로도 지도를 그쪽으로 옮겨 조각을 받으면 그때 교량으로 다시 잰다).
// - 가상 지도: GeoJSON 자료 전체를 한 번에 읽는다 (늘 같다)
import { readMapFeatures, onMapDataSettled, isVirtualMap } from './mapFeatures.js';
import { WATER_MEMORY_MIN_ZOOM, WATER_MEMORY_MAX_POINTS } from '../config.js';

// 교량으로 치지 않는 물 (수영장)
const SKIPPED_CLASSES = new Set(['swimming_pool']);

// 지도마다 기억한 물. tiles: Map(지도 조각 "z/x/y" → { shapes, points }) (오래 안 본 조각이 앞),
// shapes: 모든 조각의 물 모양을 이은 목록, points: 기억한 점 수, stale: 지도 자료를 다시 읽어야 하는지,
// version: 물 모양이 바뀔 때마다(새 물을 기억하거나, 너무 많아 오래된 것을 잊을 때) 1씩 늘린다
// (선로 분석을 기억해 둘지 정하는 데 쓴다. 이미 아는 조각을 다시 읽을 때는 그대로라서 선로를 다시 재지 않는다)
const cache = new WeakMap();

function memoryOf(map) {
  let memory = cache.get(map);
  if (!memory) {
    memory = { tiles: new Map(), shapes: [], points: 0, stale: true, version: 0 };
    cache.set(map, memory);
    // 지도를 움직였거나 새 조각을 받으면 다음에 물 위인지 잴 때 새 조각을 읽는다
    onMapDataSettled(map, () => {
      memory.stale = true;
    });
  }
  return memory;
}

function waterShapes(map) {
  const memory = memoryOf(map);
  // 가상 지도는 처음 한 번 다 읽으면 더 읽을 것이 없다
  if (isVirtualMap() && memory.tiles.has('virtual')) memory.stale = false;
  if (memory.stale) {
    memory.stale = false;
    if (learnWater(memory, readMapFeatures(map, 'water'))) {
      memory.shapes = [...memory.tiles.values()].flatMap((tile) => tile.shapes);
      memory.version += 1;
    }
  }
  return memory.shapes;
}

// 읽은 물 지물을 지도 조각별로 나눠, 처음 보는 조각만 기억에 더한다. 결과: 기억한 물이 바뀌었는지
function learnWater(memory, features) {
  const fresh = new Map(); // 처음 보는 조각 → 그 조각의 물 지물들
  const seen = new Set(); // 이번에 다시 본, 이미 아는 조각
  for (const feature of features) {
    // 가상 지도 자료에는 조각이 없다 (전체가 한 덩어리)
    const tile = feature.tile;
    if (tile && tile.z < WATER_MEMORY_MIN_ZOOM) continue;
    const key = tile ? `${tile.z}/${tile.x}/${tile.y}` : 'virtual';
    if (memory.tiles.has(key)) {
      seen.add(key);
      continue;
    }
    if (!fresh.has(key)) fresh.set(key, []);
    fresh.get(key).push(feature);
  }
  // 다시 본 조각은 "최근에 본" 쪽(뒤)으로 옮긴다 (너무 많으면 오래 안 본 앞쪽부터 잊는다)
  for (const key of seen) {
    const known = memory.tiles.get(key);
    memory.tiles.delete(key);
    memory.tiles.set(key, known);
  }
  let changed = false;
  for (const [key, list] of fresh) {
    const shapes = waterPolygons(list);
    const points = shapes.reduce((sum, { rings }) => sum + rings.reduce((n, ring) => n + ring.length, 0), 0);
    // 교량으로 칠 물이 없는 조각(수영장·물 밑 터널뿐)도 기억해서 다음에 다시 읽지 않는다
    memory.tiles.set(key, { shapes, points });
    memory.points += points;
    if (shapes.length > 0) changed = true;
  }
  // 너무 많이 기억했으면 오래 안 본 조각부터 잊는다 (가상 지도는 한 덩어리라 잊지 않는다)
  if (!isVirtualMap()) {
    for (const [key, tile] of memory.tiles) {
      if (memory.points <= WATER_MEMORY_MAX_POINTS) break;
      memory.tiles.delete(key);
      memory.points -= tile.points;
      if (tile.shapes.length > 0) changed = true;
    }
  }
  return changed;
}

// 물 지물 → 교량으로 칠 물 다각형들 [{ rings, bbox }]
function waterPolygons(features) {
  return features
    .filter((f) => !SKIPPED_CLASSES.has(f.properties.class) && f.properties.brunnel !== 'tunnel')
    .flatMap((feature) => {
      const { type, coordinates } = feature.geometry;
      if (type === 'Polygon') return [coordinates];
      if (type === 'MultiPolygon') return coordinates;
      return [];
    })
    .map((rings) => ({ rings, bbox: boundsOf(rings[0]) }));
}

// 물 모양 번호: 기억한 물 모양이 바뀔 때마다 달라진다
export function waterVersion(map) {
  waterShapes(map);
  return memoryOf(map).version;
}

// 점들([경도, 위도] 목록)이 하나씩 물 위인지 (true/false 목록). 선로 높이 분석이 쓴다 (game/trackProfile.js)
// 기억한 물은 지도 조각마다 따로라서, 이웃 조각이 겹치는 가장자리나 확대 정도가 다른 조각에 같은 물이 또 있어도
// "어느 하나라도 물이면 물"로 친다
export function waterAt(map, points) {
  const shapes = waterShapes(map);
  const box = boundsOf(points);
  const nearby = shapes.filter(({ bbox }) => overlaps(bbox, box));
  return points.map((point) =>
    nearby.some(({ rings, bbox }) => inBox(point, bbox) && insideRings(point, rings)),
  );
}

function boundsOf(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
const inBox = ([x, y], box) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];

// 점이 다각형(바깥선 + 구멍들) 안인지. 선을 몇 번 넘는지 세는 방법이라 섬(구멍)은 저절로 빠진다
function insideRings(p, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}
