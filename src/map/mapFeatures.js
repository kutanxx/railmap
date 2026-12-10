// 지도 자료(건물·도로·물) 읽기를 한곳에 모은다. 인구(population.js), 출구(exitFinder.js), 교량(water.js)이 쓴다.
// - 실제 지도: 지금 불러온 지도 타일에서 읽는다 (화면 밖 먼 곳은 없을 수 있다)
// - 가상 지도: 들고 있는 GeoJSON 자료 전체에서 읽는다 (확대 정도와 상관없이 늘 같다)
// 가상 지도 자료는 실제 지도 타일(OpenMapTiles)과 같은 이름(layer, class)을 쓰므로 읽는 쪽 코드는 같다.

import { MAP_SETTLE_MAX_WAIT_MS } from '../config.js';

const BASE_SOURCE = 'openmaptiles';

// 가상 지도 자료를 layer별로 나눠 둔 것. 실제 지도면 null
let virtual = null;

// 가상 지도를 쓴다면 그 자료(FeatureCollection)를 넘긴다
export function useVirtualMap(data) {
  virtual = new Map();
  for (const feature of data.features) {
    const { layer } = feature.properties;
    if (!virtual.has(layer)) virtual.set(layer, []);
    virtual.get(layer).push(feature);
  }
}

export const isVirtualMap = () => virtual !== null;

// 지도를 다 움직였거나 새 지도 조각을 받은 뒤, 잠깐(SETTLE_MS) 조용해지면 fn을 부른다.
// MapLibre의 'idle'은 쓰지 않는다: 열차가 달리는 동안은 매 프레임 열차를 다시 그려서 'idle'이 오지 않는다
// (5초 동안 0번, 2026-10-28 확인). 그러면 지도를 옮겨도 출구·말풍선·물 모양이 새로 읽히지 않았다
// 열차 따라가기(ui/trainFollow.js)는 매 프레임 카메라를 옮겨서 'moveend'가 매 프레임 온다 (이벤트에 followTrain 표시).
// 그러면 조용해지는 때가 없어 fn이 영영 불리지 않았다 (따라가는 동안 새로 보인 역의 출구가 안 생기고 물도 안 읽혔다).
// 그래서 따라가기 움직임이 섞인 동안은 기다리기 시작한 때부터 MAP_SETTLE_MAX_WAIT_MS가 지나면 조용하지 않아도 부른다.
// 손으로 옮기는 보통 움직임은 예전처럼 조용해질 때까지 기다린다
const SETTLE_MS = 250;
export function onMapDataSettled(map, fn) {
  let timer = null;
  let waitingSince = 0; // 지금 기다림을 시작한 때
  let capped = false; // 이번 기다림에 따라가기 움직임이 섞였는지 (그러면 최대 MAP_SETTLE_MAX_WAIT_MS까지만 기다린다)
  const later = (followMove) => {
    const now = performance.now();
    if (timer === null) {
      waitingSince = now;
      capped = false;
    }
    if (followMove) capped = true;
    clearTimeout(timer);
    const wait = capped ? Math.max(0, Math.min(SETTLE_MS, waitingSince + MAP_SETTLE_MAX_WAIT_MS - now)) : SETTLE_MS;
    timer = setTimeout(() => {
      timer = null;
      fn();
    }, wait);
  };
  map.on('moveend', (event) => later(event.followTrain === true));
  map.on('sourcedata', (event) => {
    if (event.sourceId === BASE_SOURCE && event.tile) later(false);
  });
}

// 지금 화면의 지도 자료(건물·도로)를 다 불러왔는지. 덜 불러온 채로 역을 놓으면 주변 인구가 적게 잡힌다
export const mapDataLoaded = (map) => virtual !== null || map.isSourceLoaded(BASE_SOURCE);

// layer: 'building' | 'transportation' | 'water'. 결과: GeoJSON 지물 목록 (geometry, properties)
export function readMapFeatures(map, layer) {
  if (virtual) return virtual.get(layer) ?? [];
  return map.querySourceFeatures(BASE_SOURCE, { sourceLayer: layer });
}
