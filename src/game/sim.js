// 시뮬레이션: 시간 흐름, 열차 이동, 매달 정산.
// 열차는 노선 끝에서 끝까지 왕복하고, 역마다 STATION_DWELL_SECONDS 동안 멈춘다.
// 역 사이는 출발 가속 → 최고 속도 → 꺾이는 곳 감속 → 도착 감속으로 달린다 (running.js).
// 종점에서는 앞 열차가 떠난 뒤 배차 간격(왕복 시간 ÷ 열차 수)이 지나야 출발해서, 열차가 몰려 다니지 않는다.
// 매 프레임 불리므로 계산을 가볍게 유지한다 (노선 모양과 구간별 달리는 모습은 미리 계산해 둔다).
import { distance } from '@turf/turf';
import { getState, routeCoords, routeTracks, trackLengthKm, settleMonth } from './state.js';
import { getEconomy, economyIsCurrent } from './demand.js';
import { buildRun } from './running.js';
import { STATION_DWELL_SECONDS, TIME_SCALE, SECONDS_PER_MONTH } from '../config.js';
import { trainSpec, isExpress } from './routeKinds.js';
const EPSILON = 1e-6; // 아주 작은 거리(km). "역에 딱 서 있음"을 판단할 때 쓴다
// 배차 간격을 이 비율만큼만 지나도 출발한다 (열차가 한 대일 때 계산 오차로 괜히 기다리지 않게)
const HOLD_TOLERANCE = 0.95;

// 노선 id → 미리 계산한 노선 모양
// { coords, cumulative: [각 점까지의 거리 km], length: 전체 km, stops: [각 역까지의 거리 km], color: 노선 색,
//   runs: [역 사이 구간마다 달리는 모습 (running.js)], headway: 배차 간격(게임 초),
//   departures: [첫 역, 끝 역]에서 마지막으로 열차가 떠난 게임 시각 }
const paths = new Map();

// 노선이 바뀌었을 때 (만들기, 지우기, 열차 수 바꾸기) 불러서 열차를 노선에 맞춘다
export function syncTrains() {
  const state = getState();
  const previous = new Map(paths);
  paths.clear();
  const trains = [];

  for (const route of state.routes) {
    const path = buildPath(route);
    // 종점에서 마지막으로 떠난 시각은 이어 간다 (매달 정산·배속 바꾸기마다 간격 맞추기가 풀려 열차가 몰리지 않게).
    // 지금보다 뒤의 시각은 버린다: 게임 중에 다른 파일을 불러오면 시계가 앞으로 돌아가서, 예전 게임의 시각까지 종점에서 기다렸다
    const before = previous.get(route.id);
    if (before) path.departures = before.departures.map((time) => (time <= state.elapsedSeconds ? time : -Infinity));
    paths.set(route.id, path);

    const existing = state.trains.filter((train) => train.routeId === route.id);
    if (existing.length === route.trainCount) {
      // 노선 모양이 바뀌었을 수 있으니 (되돌리기, 경유점 옮기기) 열차가 노선 밖에 있지 않게 당기고,
      // 달리던 구간은 지금 자리에서 다시 찾는다
      for (const train of existing) {
        train.distance = Math.min(train.distance, path.length);
        train.leg = null;
        train.stop = null;
      }
      trains.push(...existing);
    } else {
      // 열차 수가 바뀌면 그 노선의 열차를 새로 고르게 배치한다
      trains.push(...placeTrains(route, path));
    }
  }
  state.trains = trains;
}

// 시간을 흘린다. seconds = 실제 흐른 초 × 배속
// 결과 (효과음용): { arrivals: 이번에 역에 도착한 열차들 [{ routeId, stationId }],
//                    departures: 이번에 종점을 떠난 열차들의 노선 id 목록 }
// - 열차는 TIME_SCALE배 빠른 게임 시간으로 움직인다 (1배에서 실제 1초 = 게임 TIME_SCALE초)
// - 달력은 SECONDS_PER_MONTH초마다 한 달씩 넘어가고, 넘어갈 때 정산한다
export function stepSimulation(seconds) {
  if (seconds <= 0) return { arrivals: [], departures: [] };
  const state = getState();
  const gameSeconds = seconds * TIME_SCALE;
  const startTime = state.elapsedSeconds;
  state.elapsedSeconds += gameSeconds;
  const arrivals = [];
  const departures = [];
  for (const train of state.trains) {
    const path = paths.get(train.routeId);
    const moved = moveTrain(train, path, gameSeconds, startTime);
    for (const stop of moved.arrivals) {
      arrivals.push({ routeId: train.routeId, stationId: path.stationIds[stop] });
    }
    for (let i = 0; i < moved.departures; i++) departures.push(train.routeId);
  }

  state.monthProgress += seconds / SECONDS_PER_MONTH;
  while (state.monthProgress >= 1) {
    // 다른 게임을 막 불러와 승객 계산이 아직 끝나지 않았으면 숫자가 앞 게임 것이라 정산을 미룬다
    // (달은 1을 넘긴 채 기다리다가, 새 숫자가 들어온 뒤 프레임에 정산한다)
    if (!economyIsCurrent()) break;
    state.monthProgress -= 1;
    const { revenue, opex, dailyRiders } = getEconomy();
    settleMonth(revenue, opex, dailyRiders);
  }
  return { arrivals, departures };
}

// 지도에 그릴 열차 모양: 노선을 따라 휘는 짧은 선 (캡슐)
// shownLengthKm(lengthM): 실제 열차 길이(m, 노선 종류마다 다르다)를 받아 그릴 길이(km)를 돌려준다
// (멀리서 볼 때는 화면에서 보이게 실제보다 길게, ui/animation.js)
export function trainFeatures(shownLengthKm) {
  const features = [];
  for (const train of getState().trains) {
    const path = paths.get(train.routeId);
    const half = Math.min(shownLengthKm(path.trainLengthM), path.length) / 2;
    // 열차가 노선 끝을 넘어가 보이지 않게 가운데 위치를 안쪽으로 당긴다
    const center = Math.max(half, Math.min(path.length - half, train.distance));
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: slicePath(path, center - half, center + half) },
      properties: { id: train.id, routeColor: path.color, express: path.express },
    });
  }
  return features;
}

// 노선의 배차 간격: 종점에서 열차가 몇 초(게임 시간)마다 떠나는지 = 왕복 시간 ÷ 열차 수. 열차가 없으면 0
export function routeHeadway(routeId) {
  return paths.get(routeId)?.headway ?? 0;
}

// 열차마다 지금 자리와 빠르기 (효과음용: 레일 덜컹 소리, ui/railClack.js)
// 결과: [{ coord: [경도, 위도], speedRatio: 최고 속도 대비 0~1 (서 있으면 0) }]
export function trainMotion() {
  return getState().trains.map((train) => {
    const path = paths.get(train.routeId);
    const cruise = path.cruise; // m/s
    let speedRatio = 0;
    if (train.leg !== null && train.dwell <= 0) {
      // 앞뒤 0.5초(게임 시간) 동안 간 거리로 빠르기를 잰다
      const run = path.runs[train.leg];
      const time = train.direction > 0 ? train.legTime : run.seconds - train.legTime;
      const from = Math.max(0, time - 0.5);
      const to = Math.min(run.seconds, time + 0.5);
      if (to > from) speedRatio = ((run.positionAt(to) - run.positionAt(from)) * 1000) / (to - from) / cruise;
    }
    return { coord: pointAt(path, train.distance), speedRatio: Math.min(1, speedRatio) };
  });
}

// 열차 하나의 지금 자리와 역 (열차 따라가기 카메라, ui/trainFollow.js). 열차가 없어졌으면 null
// 결과: { coord: [경도, 위도], routeId, stopped: 역에 서 있는지, stationId: 서 있는 역 또는 다음에 설 역 (모르면 null) }
export function trainInfo(trainId) {
  const train = getState().trains.find((candidate) => candidate.id === trainId);
  const path = train && paths.get(train.routeId);
  if (!path) return null;
  const standing = train.leg === null ? stopIndexAt(path.stops, train.distance) : -1;
  // 달리는 구간: 아는 구간, 모르면(막 불러와 아직 안 움직임) 지금 자리에서 찾는다 (resumeLeg와 같은 방법)
  let leg = train.leg;
  if (leg === null) {
    leg = path.stops.findIndex((stop, i) => i < path.stops.length - 1 && train.distance < path.stops[i + 1]);
    if (leg < 0) leg = path.stops.length - 2;
  }
  const stop = standing >= 0 ? standing : train.direction > 0 ? leg + 1 : leg;
  return {
    coord: pointAt(path, train.distance),
    routeId: train.routeId,
    stopped: standing >= 0,
    stationId: path.stationIds[stop] ?? null,
  };
}

// ── 안쪽에서만 쓰는 계산 ──────────────────

function buildPath(route) {
  const coords = routeCoords(route);
  const cumulative = [0];
  for (let i = 1; i < coords.length; i++) {
    cumulative.push(cumulative[i - 1] + distance(coords[i - 1], coords[i]));
  }
  // 역 위치 = 앞 구간 선로 길이를 차례로 더한 값
  const stops = [0];
  for (const track of routeTracks(route)) {
    stops.push(stops[stops.length - 1] + trackLengthKm(track));
  }
  const spec = trainSpec(route); // 노선 종류(지하철·광역급행)마다 열차 성능
  const path = { coords, cumulative, length: cumulative[cumulative.length - 1], stops, color: route.color };
  path.cruise = spec.speedKmh / 3.6; // 최고 속도 (m/s)
  path.trainLengthM = spec.lengthM;
  path.express = isExpress(route);
  path.stationIds = [...route.stations]; // stops[i] 자리의 역 id
  // 역 사이 구간마다 달리는 모습
  path.runs = stops.slice(1).map((end, i) => buildRun(slicePath(path, stops[i], end), spec));
  // 왕복 한 바퀴 = 달리는 시간 × 2 + 역에 서는 시간 (가운데 역은 오가며 두 번, 끝 역은 한 번)
  const runSeconds = path.runs.reduce((sum, run) => sum + run.seconds, 0);
  const roundTrip = 2 * runSeconds + (2 * stops.length - 2) * STATION_DWELL_SECONDS;
  path.headway = route.trainCount > 0 ? roundTrip / route.trainCount : 0;
  path.departures = [-Infinity, -Infinity];
  return path;
}

// 노선의 열차를 왕복 한 바퀴 위에 같은 간격으로 놓는다
function placeTrains(route, path) {
  const trains = [];
  const roundTrip = path.length * 2;
  for (let i = 0; i < route.trainCount; i++) {
    const position = (roundTrip * i) / route.trainCount;
    // 반 바퀴 지점(열차가 짝수 대일 때)은 끝 역이라 되돌아오는 쪽으로 놓는다
    const goingForward = position < path.length;
    trains.push({
      id: `${route.id}-${i + 1}`,
      routeId: route.id,
      distance: goingForward ? position : roundTrip - position,
      direction: goingForward ? 1 : -1,
      dwell: position === 0 ? STATION_DWELL_SECONDS : 0,
      leg: null, // 달리는 중인 구간 번호 (역에 서 있으면 null)
      legTime: 0, // 그 구간에서 출발한 뒤 흐른 게임 초
      stop: null, // 마지막으로 도착한 역 번호 (path.stops의 번호. 모르면 null)
    });
  }
  return trains;
}

// 열차 하나를 seconds초만큼 움직인다. 역에 닿으면 멈추고, 끝 역에서는 방향을 바꾼다
// startTime: 이번 움직임이 시작된 게임 시각 (종점에서 배차 간격을 잴 때 쓴다)
// 결과: { arrivals: 이번에 도착한 역 번호들 (path.stops의 번호), departures: 종점을 떠난 횟수 }
function moveTrain(train, path, seconds, startTime) {
  const last = path.stops.length - 1;
  let remaining = seconds;
  const arrivals = [];
  let departures = 0;
  while (remaining > 0) {
    if (train.dwell > 0) {
      const waited = Math.min(train.dwell, remaining);
      train.dwell -= waited;
      remaining -= waited;
      continue;
    }

    if (train.leg === null) {
      // 방금 도착한 역 번호를 먼저 쓴다: 두 역이 같은 자리에 있으면 거리만으로는 앞 역으로 잘못 찾아서
      // 열차가 그 두 역 사이만 끝없이 오갔다
      const known = train.stop != null && Math.abs(path.stops[train.stop] - train.distance) < EPSILON;
      const stop = known ? train.stop : stopIndexAt(path.stops, train.distance);
      if (stop < 0) {
        // 역 사이에 있는데 구간을 모른다 (막 배치했거나 노선이 바뀜): 지금 자리에서 이어 달린다
        resumeLeg(train, path);
      } else {
        // 종점에서는 앞 열차가 떠난 뒤 배차 간격이 지나야 출발한다
        const terminal = stop === 0 ? 0 : stop === last ? 1 : -1;
        if (terminal >= 0 && path.headway > 0) {
          const now = startTime + (seconds - remaining);
          const wait = path.departures[terminal] + path.headway * HOLD_TOLERANCE - now;
          if (wait > 0) {
            remaining -= Math.min(wait, remaining);
            continue;
          }
          path.departures[terminal] = now;
        }
        if (terminal >= 0) departures += 1;
        // 끝 역에서는 갈 수 있는 쪽이 하나뿐이다
        if (stop === 0) train.direction = 1;
        if (stop === last) train.direction = -1;
        train.leg = train.direction > 0 ? stop : stop - 1;
        train.legTime = 0;
      }
    }

    const run = path.runs[train.leg];
    const left = run.seconds - train.legTime;
    if (left > remaining) {
      train.legTime += remaining;
      train.distance = legPosition(path, train);
      return { arrivals, departures };
    }

    // 역 도착
    remaining -= left;
    const stop = train.direction > 0 ? train.leg + 1 : train.leg;
    train.distance = path.stops[stop];
    train.stop = stop;
    train.leg = null;
    train.legTime = 0;
    train.dwell = STATION_DWELL_SECONDS;
    arrivals.push(stop);
    if (stop === 0) train.direction = 1;
    if (stop === last) train.direction = -1;
  }
  return { arrivals, departures };
}

// 역에 딱 서 있으면 그 역 번호, 아니면 −1
function stopIndexAt(stops, position) {
  return stops.findIndex((stop) => Math.abs(stop - position) < EPSILON);
}

// 구간에서 출발한 뒤 흐른 시간으로 노선 위 거리를 구한다.
// 가속과 감속이 같아서, 거꾸로 달릴 때는 앞으로 달리는 모습을 시간만 뒤집어 쓴다
function legPosition(path, train) {
  const run = path.runs[train.leg];
  const start = path.stops[train.leg];
  const scale = run.km > 0 ? (path.stops[train.leg + 1] - start) / run.km : 0;
  const time = train.direction > 0 ? train.legTime : run.seconds - train.legTime;
  return start + run.positionAt(time) * scale;
}

// 역 사이에 있는 열차가 어느 구간을 얼마나 달렸는지 지금 자리로 찾는다
function resumeLeg(train, path) {
  let leg = path.stops.findIndex((stop, i) => i < path.stops.length - 1 && train.distance < path.stops[i + 1]);
  if (leg < 0) leg = path.stops.length - 2;
  const run = path.runs[leg];
  const start = path.stops[leg];
  const scale = run.km > 0 ? (path.stops[leg + 1] - start) / run.km : 0;
  const forwardTime = run.timeAt(scale > 0 ? (train.distance - start) / scale : 0);
  train.leg = leg;
  train.legTime = train.direction > 0 ? forwardTime : run.seconds - forwardTime;
}

// 노선 위 from km ~ to km 구간의 좌표들
function slicePath(path, from, to) {
  const coords = [pointAt(path, from)];
  for (let i = 0; i < path.coords.length; i++) {
    if (path.cumulative[i] > from && path.cumulative[i] < to) coords.push(path.coords[i]);
  }
  coords.push(pointAt(path, to));
  return coords;
}

// 노선 위 d km 지점의 좌표 (가까운 두 점 사이를 비례로 나눈다)
function pointAt(path, d) {
  const { coords, cumulative } = path;
  for (let i = 1; i < coords.length; i++) {
    if (d <= cumulative[i]) {
      const segment = cumulative[i] - cumulative[i - 1];
      const t = segment > 0 ? (d - cumulative[i - 1]) / segment : 0;
      const [x1, y1] = coords[i - 1];
      const [x2, y2] = coords[i];
      return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    }
  }
  return coords[coords.length - 1];
}
