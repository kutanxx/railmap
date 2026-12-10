// 노선 고치기: 만들기, 이름·색·열차 수 바꾸기, 역 끼워넣기·빼기, 지우기.
// 모든 바뀜은 state.js의 change()를 거쳐 되돌리기 기록에 남는다.
import { DEFAULT_TRAINS_PER_ROUTE, MIN_HEADWAY_MINUTES, MAX_TRAINS_TOTAL } from '../config.js';
import { getState, change, canAfford, findStation, findTrackBetween, findRoute } from './state.js';
import { routeColorFor, routeNameFor, expressNameAndColor } from './routeColors.js';
import { kindOf, trainSpec } from './routeKinds.js';
import { roundTripMinutes } from './tripFinder.js';

// 노선 번호 (1호선이면 1). 노선 id가 "r번호"라서 이름을 바꿔도 번호는 그대로다
export const routeNumber = (route) => Number(route.id.slice(1));

// 노선을 만들 때 내는 돈: 기본 열차 값 (kind: 'subway' 지하철 | 'express' 광역급행, routeKinds.js)
export function newRouteCost(kind = 'subway') {
  return DEFAULT_TRAINS_PER_ROUTE * trainSpec(kind).trainCost;
}

// 역 id 목록 순서대로 노선을 만들고, 만든 노선을 돌려준다
// 이름과 색은 그 도시의 실제 노선을 차례로 받는다 (서울 "1호선"·남색, 런던 "베이커루선"·갈색 …. 모자라면 "n호선"·추천 색, routeColors.js)
// 기본 열차 값을 빚 한도 안에서 낼 수 없으면 만들지 않고 null을 돌려준다
// kind: 'subway'(지하철) | 'express'(광역급행). 광역급행은 이름·색을 광역급행 목록에서 받는다 (서울 "GTX-A")
export function addRoute(stationIds, kind = 'subway') {
  return change(null, () => {
    const state = getState();
    // 지도 전체 열차가 한도(MAX_TRAINS_TOTAL)에 닿았으면 열차 없이 만들고 열차 값도 내지 않는다 (노선 패널이 이유를 알려준다)
    const trains = Math.min(DEFAULT_TRAINS_PER_ROUTE, Math.max(0, MAX_TRAINS_TOTAL - totalTrains()));
    const cost = trains * trainSpec(kind).trainCost;
    if (!canAfford(cost)) return null;
    state.money -= cost;
    const number = state.nextRouteNumber;
    state.nextRouteNumber += 1;
    const express = kindOf(kind) === 'express';
    const { name, color } = express
      ? expressNameAndColor(number, new Set(state.routes.map((route) => route.name)))
      : { name: routeNameFor(number), color: routeColorFor(number) };
    const route = {
      id: `r${number}`,
      name,
      color,
      stations: stationIds,
      trainCount: trains,
    };
    // 지하철은 따로 적지 않는다 (예전 저장 파일과 같은 모양)
    if (express) route.kind = 'express';
    state.routes.push(route);
    return route;
  });
}

// 노선 하나를 고치는 바뀜들의 공통 모양
function changeRoute(key, id, edit) {
  return change(key, () => {
    const route = findRoute(id);
    if (!route) return null;
    edit(route);
    return route;
  });
}

// 이름·색이 이미 그 값이면 아무것도 하지 않는다 (같은 값으로 바꾼 것이 되돌리기 기록에 남아 다시 하기를 지우지 않게)
export function renameRoute(id, name) {
  if (findRoute(id)?.name === name) return;
  changeRoute(`rename-route:${id}`, id, (route) => {
    route.name = name;
  });
}

export function recolorRoute(id, color) {
  if (findRoute(id)?.color === color) return;
  changeRoute(null, id, (route) => {
    route.color = color;
  });
}

// 열차 수를 바꿀 때 내는 돈: 늘린 대수 × 그 노선 종류의 열차 값 (줄이면 0, 돌려받지 않는다)
export function trainPurchaseCost(route, count) {
  return Math.max(0, count - route.trainCount) * trainSpec(route).trainCost;
}

// 노선을 kind 종류로 바꾼 모습 (바꾸기 전에 최대 열차 수·값을 미리 재 볼 때)
function asKind(route, kind) {
  const copy = { ...route };
  if (kindOf(kind) === 'express') copy.kind = 'express';
  else delete copy.kind;
  return copy;
}

// 노선 종류를 바꾸면 남는 열차 수: 광역급행은 빨라서 왕복 시간이 짧아지므로, 열차 사이 최소 간격을 넘는 열차는 뺀다
export function kindChangeTrains(route, kind) {
  return Math.min(route.trainCount, maxTrainCount(asKind(route, kind)));
}

// 노선 종류를 바꿀 때 내는 돈: 남는 열차들을 새 종류로 바꾸는 값 차이 (더 싼 종류로 바꾸면 0, 돌려받지 않는다)
export function kindChangeCost(route, kind) {
  return Math.max(0, kindChangeTrains(route, kind) * (trainSpec(kind).trainCost - trainSpec(route).trainCost));
}

// 노선 종류를 바꾼다 (지하철 ↔ 광역급행). 이름·색은 그대로 둔다. 열차 사이가 너무 좁아지면 열차를 줄인다 (kindChangeTrains).
// 돈이 모자라면 바꾸지 않고 null. 이미 그 종류면 아무것도 바꾸지 않고 노선을 그대로 돌려준다 (되돌리기 기록에도 남기지 않는다)
export function setRouteKind(id, kind) {
  const current = findRoute(id);
  if (current && kindOf(current) === kindOf(kind)) return current;
  return change(null, () => {
    const route = findRoute(id);
    if (!route) return null;
    const cost = kindChangeCost(route, kind);
    if (!canAfford(cost)) return null;
    getState().money -= cost;
    route.trainCount = kindChangeTrains(route, kind);
    if (kindOf(kind) === 'express') route.kind = 'express';
    else delete route.kind;
    return route;
  });
}

// 노선을 복제한다: 같은 역 순서로 새 노선을 만든다 (이름·색은 다음 차례, 기본 열차 값을 낸다)
// 급행·완행처럼 비슷한 노선을 여러 개 만들 때 쓴다. 결과: 새 노선, 돈이 모자라면 null
export function duplicateRoute(id) {
  const route = findRoute(id);
  return route ? addRoute([...route.stations], kindOf(route)) : null;
}

// 노선의 역 순서를 바꾼다: from번째 역을 to번째 자리로 옮긴다
// 바뀐 순서에서도 이웃한 역끼리 선로로 바로 이어져 있어야 한다. 결과: 바꿨으면 null, 못 바꾸면 이유(글)
export function moveRouteStop(routeId, from, to) {
  const route = findRoute(routeId);
  if (!route) return '이 노선은 이제 없어요.';
  // 순환선([A,B,C,A])은 한 바퀴(A,B,C)에서 옮기고 다시 첫 역으로 닫는다 (끝의 A를 옮겨 고리가 열리지 않게).
  // 목록 맨 끝(닫는 첫 역)은 맨 앞 자리로 친다
  const loop = isLoop(route.stations);
  const stations = loop ? route.stations.slice(0, -1) : [...route.stations];
  const last = stations.length - 1;
  const fromIndex = loop && from > last ? 0 : from;
  const toIndex = loop ? Math.min(to, last) : to;
  const [moved] = stations.splice(fromIndex, 1);
  stations.splice(toIndex, 0, moved);
  if (loop) stations.push(stations[0]);
  for (let i = 1; i < stations.length; i++) {
    if (!findTrackBetween(stations[i - 1], stations[i])) {
      const a = findStation(stations[i - 1]).name;
      const b = findStation(stations[i]).name;
      return `${a}과(와) ${b} 사이에 선로가 없어서 그 순서로는 바꿀 수 없어요.`;
    }
  }
  changeRoute(null, routeId, (target) => {
    target.stations = stations;
  });
  return null;
}

// 노선에 넣을 수 있는 최대 열차 수: 배차 간격이 MIN_HEADWAY_MINUTES분보다 짧아지지 않을 만큼 (왕복 시간 ÷ 이 값, 적어도 1대).
// 지도 전체 한도는 trainLimit이 함께 본다
export function maxTrainCount(route) {
  return Math.max(1, Math.floor(roundTripMinutes(route) / MIN_HEADWAY_MINUTES));
}

// 지도 전체 열차 수
const totalTrains = () => getState().routes.reduce((sum, route) => sum + route.trainCount, 0);

// 이 노선의 열차 수 한도와 그 까닭: { max, reason: 'headway'(노선 하나의 한도) | 'total'(지도 전체 한도 MAX_TRAINS_TOTAL) }
// 예전 저장이 이미 지도 전체 한도를 넘었으면 지금 열차 수까지만 (줄이지는 않는다)
export function trainLimit(route) {
  const own = maxTrainCount(route);
  const room = MAX_TRAINS_TOTAL - (totalTrains() - route.trainCount);
  return room < own ? { max: Math.max(route.trainCount, room), reason: 'total' } : { max: own, reason: 'headway' };
}

// 노선의 열차 수를 바꾼다 (0 ~ trainLimit의 max)
// 늘린 열차 값을 빚 한도 안에서 낼 수 없으면 바꾸지 않고 null을 돌려준다.
// 한도에 맞춘 열차 수가 지금과 같으면 아무것도 바꾸지 않고 노선을 그대로 돌려준다 (되돌리기 기록에도 남기지 않는다)
export function setRouteTrainCount(id, count) {
  const current = findRoute(id);
  if (current && Math.max(0, Math.min(trainLimit(current).max, count)) === current.trainCount) return current;
  return change(null, () => {
    const route = findRoute(id);
    if (!route) return null;
    const next = Math.max(0, Math.min(trainLimit(route).max, count));
    const cost = trainPurchaseCost(route, next);
    if (!canAfford(cost)) return null;
    getState().money -= cost;
    route.trainCount = next;
    return route;
  });
}

export function removeRoute(id) {
  change(null, () => {
    const state = getState();
    state.routes = state.routes.filter((route) => route.id !== id);
    return true;
  });
}

// 순환선인지: 첫 역으로 다시 돌아오는 노선 ([A, B, C, A])
const isLoop = (stops) => stops.length > 2 && stops[0] === stops.at(-1);

// 노선에 역을 끼워넣는다. 선로로 이어지는 자리(맨 앞, 맨 뒤, 두 역 사이)를 알아서 찾는다
// 순환선은 고리가 끊기지 않게 이웃한 두 역 사이에만 끼운다 (마지막 역과 첫 역 사이도 된다)
// 결과: 넣었으면 null, 못 넣으면 이유(글)
export function insertStationIntoRoute(routeId, stationId) {
  const route = findRoute(routeId);
  if (!route) return '이 노선은 이제 없어요.';
  if (route.stations.includes(stationId)) return '이미 이 노선에 들어 있는 역이에요.';

  const stops = route.stations;
  const linked = (a) => Boolean(findTrackBetween(a, stationId));
  let position = -1;
  // 두 역 사이에 끼울 수 있는 자리를 먼저 찾고, 없으면 끝에 붙인다
  for (let i = 0; i < stops.length - 1 && position < 0; i++) {
    if (linked(stops[i]) && linked(stops[i + 1])) position = i + 1;
  }
  if (position < 0 && isLoop(stops)) {
    const name = findStation(stationId).name;
    return stops.some(linked)
      ? `순환선에는 이웃한 두 역과 모두 선로로 이어진 역만 끼울 수 있어요. ${name}을(를) 이웃한 역과도 [선로]로 이어주세요.`
      : `${name}은(는) 이 노선의 역과 선로로 이어져 있지 않아요. 먼저 [선로]로 이어주세요.`;
  }
  if (position < 0 && linked(stops[stops.length - 1])) position = stops.length;
  if (position < 0 && linked(stops[0])) position = 0;
  if (position < 0) {
    return `${findStation(stationId).name}은(는) 이 노선의 역과 선로로 이어져 있지 않아요. 먼저 [선로]로 이어주세요.`;
  }

  changeRoute(null, routeId, (target) => {
    target.stations.splice(position, 0, stationId);
  });
  return null;
}

// 노선에서 역을 뺀다
// 순환선([A, B, C, D, A])은 앞뒤 역(고리에서 이웃한 두 역)을 이어 고리를 그대로 둔다. 첫 역을 빼면 다음 역에서 고리를 다시 닫는다
// ([B, C, D, B]). 역이 둘만 남으면 고리가 될 수 없어 두 역을 오가는 노선이 된다
// 결과: 뺐으면 null, 못 빼면 이유(글)
export function removeStationFromRoute(routeId, stationId) {
  const route = findRoute(routeId);
  if (!route) return '이 노선은 이제 없어요.';
  const index = route.stations.indexOf(stationId);
  if (index < 0) return '이 노선에 들어 있지 않은 역이에요.';
  const loop = isLoop(route.stations);
  // 순환선은 첫 역이 끝에 한 번 더 있으므로 한 바퀴의 역들만 본다
  const ring = loop ? route.stations.slice(0, -1) : route.stations;
  if (ring.length <= 2) return '노선에는 역이 2개 이상 있어야 해요. 노선 자체를 지우려면 [노선 삭제]를 누르세요.';
  // 가운데 역(순환선은 모든 역)을 빼려면 앞뒤 역이 선로로 바로 이어져 있어야 한다
  const isMiddle = loop || (index > 0 && index < ring.length - 1);
  if (isMiddle) {
    const before = ring[(index - 1 + ring.length) % ring.length];
    const after = ring[(index + 1) % ring.length];
    if (!findTrackBetween(before, after)) {
      return `${findStation(before).name}과(와) ${findStation(after).name} 사이에 선로가 없어서 뺄 수 없어요.`;
    }
  }
  let stations = route.stations.filter((stop, i) => i !== index);
  if (loop) {
    const rest = ring.filter((stop) => stop !== stationId);
    // 첫 역을 뺐으면 다음 역부터 한 바퀴, 아니면 첫 역 그대로. 남은 역이 셋 이상이어야 고리로 닫는다
    stations = rest.length >= 3 ? [...rest, rest[0]] : rest;
  }
  changeRoute(null, routeId, (target) => {
    target.stations = stations;
  });
  return null;
}
