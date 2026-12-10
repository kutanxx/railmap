// 저장과 불러오기.
// - 자동 저장: 상태가 바뀌면 잠깐 기다렸다가 브라우저 저장 공간(localStorage)에 저장한다
// - 내보내기: 저장 내용을 JSON 파일로 받는다
// - 불러오기: JSON 파일을 읽어 그 상태로 바꾼다
// 지도(지역)마다 저장 칸이 따로 있고, 저장 파일에도 어느 지도인지 적어 둔다
// 역 주변 건물 칸은 격자 번호로 작게 적는다 (cellPacking.js. 예전 파일의 경도·위도 칸도 그대로 읽는다)
import { START_YEAR, START_MONTH, MAX_TRAINS_TOTAL } from '../config.js';
import { packCells, unpackCells } from './cellPacking.js';
import { achievedGoalKeys } from './goals.js';
import { REGIONS } from '../regions.js';
import { getRegion, isSandbox } from './region.js';
import {
  getState,
  subscribe,
  notify,
  snapshotNetwork,
  restoreNetwork,
  clearHistory,
} from './state.js';
import { resetBuildLog } from './buildLog.js';
import { markNetworkReplaced } from './demand.js';

const state = getState();

export const SAVE_VERSION = 1;

// 역 목록을 저장용으로: 건물 칸(cells)을 격자 번호(cellGrid)로 바꿔 적는다 (못 바꾸는 역은 그대로)
function packStations(network) {
  const stations = network.stations.map(({ cells, ...station }) => {
    const grid = cells ? packCells(station.coord, cells) : null;
    return grid ? { ...station, cellGrid: grid } : { ...station, cells };
  });
  return { ...network, stations };
}

// 저장할 내용 (열차 위치는 저장하지 않고, 불러올 때 노선에 맞춰 새로 놓는다)
export function saveData() {
  const data = {
    version: SAVE_VERSION,
    region: getRegion().id,
    network: packStations(snapshotNetwork()),
    speed: state.speed,
    elapsedSeconds: state.elapsedSeconds,
    year: state.year,
    month: state.month,
    monthProgress: state.monthProgress,
    lastSettlement: state.lastSettlement,
    monthlyRecords: state.monthlyRecords,
    monthsOverDebtLimit: state.monthsOverDebtLimit,
    bankrupt: state.bankrupt,
    achievedGoals: state.achievedGoals,
    buildLog: state.buildLog,
    // 저장한 때 (실제 시각, 밀리초). 시작 화면에서 가장 최근 게임을 크게 보여줄 때 쓴다
    savedAt: Date.now(),
  };
  // 샌드박스에서 만든 저장이면 적어 둔다 (샌드박스도 공사비만큼 자금 숫자가 줄어서, 일반 게임에 불러오면 안 된다. importFromFile)
  if (isSandbox()) data.sandbox = true;
  return data;
}

// ── 망가진 노선망 살피기 ─────────────────────
// 망가진 파일이나 일부러 고친 공유 링크가 게임을 멈추지 않게, 불러오기 전에 노선망을 살핀다.
// 열차는 "노선의 이웃한 두 역 사이에는 지은 선로가 있다"를 믿고 놓는데(sim.js), 이것이 깨진 노선망을 불러오면
// 열차를 놓다가 게임이 멈췄고, 그 저장을 열 때마다 또 멈췄다

const validCoord = (coord) => Array.isArray(coord) && coord.length === 2 && coord.every(Number.isFinite);
// 두 역 사이 (방향 상관없이) 이름
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
// id 뒤 번호 ("s12" → 12, 번호가 아니면 0)
const idNumber = (item) => Number(String(item.id).slice(1)) || 0;

// 노선망을 살펴, 문제가 있는 것을 뺀 노선망과 찾은 문제(쉬운 글) 목록을 돌려준다 { network, problems }
// - 자리가 이상한 역, 같은 id의 두 번째 역은 뺀다
// - 없는 역을 잇거나 한 역에서 같은 역으로 가거나 경유점이 이상한 선로는 뺀다
// - 역이 둘보다 적거나, 없는 역을 지나거나, 이웃한 두 역 사이에 지은 선로가 없는 노선은 뺀다
// - 열차 수는 0 ~ MAX_TRAINS_TOTAL 정수로 맞춘다
// - 다음에 붙일 번호는 이미 쓴 번호보다 크게 맞춘다 (새로 지은 역·선로·노선의 id가 겹치지 않게)
// 제대로 된 게임 저장은 하나도 바뀌지 않는다
function checkNetwork(network) {
  const problems = [];
  const stationIds = new Set();
  const stations = network.stations.filter((station) => {
    const ok = typeof station?.id === 'string' && !stationIds.has(station.id) && validCoord(station.coord);
    if (ok) stationIds.add(station.id);
    return ok;
  });
  if (stations.length < network.stations.length) problems.push('자리가 잘못된 역이 있어요');

  const tracks = network.tracks.filter(
    (track) =>
      typeof track?.id === 'string' &&
      stationIds.has(track.from) &&
      stationIds.has(track.to) &&
      track.from !== track.to &&
      Array.isArray(track.waypoints) &&
      track.waypoints.every(validCoord),
  );
  if (tracks.length < network.tracks.length) problems.push('없는 역을 잇는 선로가 있어요');
  const built = new Set(tracks.filter((track) => !track.planned).map((track) => pairKey(track.from, track.to)));

  // 노선마다 문제(글)를 찾는다. 문제가 없으면 null
  const routeIds = new Set();
  const routeProblem = (route) => {
    const stops = route?.stations;
    if (typeof route?.id !== 'string' || routeIds.has(route.id)) return '번호가 겹치는 노선이 있어요';
    if (!Array.isArray(stops) || stops.length < 2) return '역이 2개보다 적은 노선이 있어요';
    if (!stops.every((id) => stationIds.has(id))) return '없는 역을 지나는 노선이 있어요';
    for (let i = 1; i < stops.length; i++) {
      if (stops[i - 1] === stops[i] || !built.has(pairKey(stops[i - 1], stops[i]))) {
        return '선로가 없는 두 역을 잇는 노선이 있어요';
      }
    }
    routeIds.add(route.id);
    return null;
  };
  const routes = network.routes.filter((route) => {
    const problem = routeProblem(route);
    if (problem) problems.push(problem);
    return !problem;
  });
  const fixedRoutes = routes.map((route) => {
    const count = Number.isInteger(route.trainCount) ? route.trainCount : Math.floor(Number(route.trainCount)) || 0;
    const trainCount = Math.max(0, Math.min(MAX_TRAINS_TOTAL, count));
    if (trainCount === route.trainCount) return route;
    problems.push('열차 수가 잘못된 노선이 있어요');
    return { ...route, trainCount };
  });

  const next = (items, saved) => Math.max(Number.isInteger(saved) ? saved : 1, ...items.map((item) => idNumber(item) + 1));
  return {
    network: {
      ...network,
      stations,
      tracks,
      routes: fixedRoutes,
      nextStationNumber: next(stations, network.nextStationNumber),
      nextTrackNumber: next(tracks, network.nextTrackNumber),
      nextRouteNumber: next(fixedRoutes, network.nextRouteNumber),
    },
    problems,
  };
}

// 노선망에 문제가 있으면 첫 문제(쉬운 글), 없으면 null (공유 링크를 받을 때 망가진 링크를 미리 알려준다, share.js)
export function networkProblem(network) {
  return checkNetwork(network).problems[0] ?? null;
}

// 저장한 내용을 불러온다. 형식이 맞지 않으면 이유를 담은 에러를 던진다
export function loadData(data) {
  const network = data?.network;
  if (data?.version !== SAVE_VERSION || !network) {
    throw new Error('레일맵 저장 파일이 아니거나, 지원하지 않는 버전이에요.');
  }
  for (const key of ['stations', 'tracks', 'routes']) {
    if (!Array.isArray(network[key])) throw new Error(`저장 파일에 ${key} 목록이 없어요.`);
  }
  // 다른 지도의 게임은 불러오지 않는다 (지도 이름이 없는 예전 파일은 서울 게임이다)
  const region = data.region ?? 'seoul';
  if (region !== getRegion().id) {
    const name = REGIONS[region]?.name ?? region;
    throw new Error(`${name} 지도의 저장 파일이에요. 시작 화면에서 ${name} 지도를 골라 불러오세요.`);
  }
  // 망가진 노선망은 문제가 있는 것만 빼고 연다 (열 때마다 게임이 멈추던 저장도 다시 열리게). 이유는 콘솔에 남긴다
  const checked = checkNetwork(network);
  if (checked.problems.length > 0) console.warn('저장된 노선망의 망가진 부분을 빼고 불러왔어요:', checked.problems);
  // 격자 번호로 적은 건물 칸은 경도·위도로 되돌린다 (예전 파일은 cells 그대로)
  const stations = checked.network.stations.map(({ cellGrid, ...station }) =>
    cellGrid ? { ...station, cells: unpackCells(station.coord, cellGrid) } : station,
  );
  restoreNetwork({ ...checked.network, stations });
  state.money = network.money;
  state.trains = [];
  state.speed = data.speed;
  state.elapsedSeconds = data.elapsedSeconds;
  state.year = data.year;
  state.month = data.month;
  state.monthProgress = data.monthProgress;
  state.lastSettlement = data.lastSettlement;
  // 통계 기록이 없는 예전 저장 파일은 기록 없이 시작한다 (다음 정산부터 쌓인다)
  state.monthlyRecords = Array.isArray(data.monthlyRecords) ? [...data.monthlyRecords] : [];
  // 빚·파산 기록이 없는 예전 저장 파일은 빚이 없던 것으로 친다.
  // 샌드박스는 빚·파산이 없으니 지운다 (일반 게임에서 파산한 파일을 샌드박스에 불러와도 막히지 않게)
  state.monthsOverDebtLimit = isSandbox() ? 0 : (data.monthsOverDebtLimit ?? 0);
  state.bankrupt = isSandbox() ? false : (data.bankrupt ?? false);
  // 목표 기록이 없는 예전 저장 파일은 아직 아무 목표도 이루지 않은 것으로 친다 (지금 상태로 다시 확인된다)
  state.achievedGoals = Array.isArray(data.achievedGoals) ? achievedGoalKeys(data.achievedGoals) : [];
  // 짓기 기록 (없는 예전 파일·실제 노선망·공유받은 노선망은 지금 노선망을 첫 장면으로 적고 시작한다)
  resetBuildLog(data.buildLog);
  clearHistory();
  // 승객 계산 숫자는 아직 앞 게임 것이다: 새 숫자가 나올 때까지 매달 정산을 미룬다 (demand.js, sim.js)
  markNetworkReplaced();
  notify();
}

// 처음 상태로 돌아간다
export function resetGame() {
  restoreNetwork({
    stations: [],
    tracks: [],
    routes: [],
    nextStationNumber: 1,
    nextTrackNumber: 1,
    nextRouteNumber: 1,
  });
  state.trains = [];
  state.money = getRegion().startMoney;
  // 새 게임은 멈춘 채 시작한다 (튜토리얼·화면을 읽는 동안 몇 달이 흘러가지 않게. 튜토리얼 4단계가 [1배]를 안내한다)
  state.speed = 0;
  state.elapsedSeconds = 0;
  state.year = START_YEAR;
  state.month = START_MONTH;
  state.monthProgress = 0;
  state.lastSettlement = null;
  state.monthlyRecords = [];
  state.monthsOverDebtLimit = 0;
  state.bankrupt = false;
  state.achievedGoals = [];
  resetBuildLog([]);
  clearHistory();
  markNetworkReplaced();
  notify();
}

const AUTOSAVE_DELAY_MS = 1000; // 바뀐 뒤 이만큼 조용하면 저장한다 (연달아 바뀔 때 매번 저장하지 않게)

// 지도마다 브라우저 저장 칸 이름 (서울은 예전부터 쓰던 이름 그대로). 샌드박스는 칸이 따로다
const storageKey = (regionId, sandbox = isSandbox()) =>
  `${regionId === 'seoul' ? 'railmap-save' : `railmap-save-${regionId}`}${sandbox ? '-sandbox' : ''}`;

// 시작 화면에 보여줄 그 지도의 저장 상태: 저장이 없으면 null, 있으면 { year, month, routeCount, savedAt }, 읽을 수 없으면 { broken: true }
// sandbox: 샌드박스 저장 칸을 볼지
export function savedGameInfo(regionId, sandbox = false) {
  const text = localStorage.getItem(storageKey(regionId, sandbox));
  if (text === null) return null;
  try {
    const { year, month, network, savedAt } = JSON.parse(text);
    // 저장한 때가 없는 예전 저장은 0 (가장 오래된 것으로 친다)
    return { year, month, routeCount: network?.routes?.length ?? 0, savedAt: savedAt ?? 0 };
  } catch {
    // 망가진 저장은 이 지도를 고르면 새 게임으로 시작하면서 이유를 알려준다 (main.js)
    return { broken: true };
  }
}

// 받은 노선망(공유 링크, game/share.js)을 그 지도의 샌드박스 저장 칸에 넣는다. 있던 샌드박스 저장은 바뀐다
// (덮어쓰기 전에 시작 화면이 묻는다, ui/shareLink.js)
export function writeSandboxSave(data) {
  localStorage.setItem(storageKey(data.region, true), JSON.stringify({ ...data, sandbox: true, savedAt: Date.now() }));
}

// 브라우저에 저장해 둔 게임이 있으면 불러온다. 불러왔으면 true
// 저장 내용이 망가졌으면 이유를 담은 에러를 던진다
export function loadFromBrowser() {
  const text = localStorage.getItem(storageKey(getRegion().id));
  if (text === null) return false;
  loadData(JSON.parse(text));
  return true;
}

// 자동 저장을 켠다. 저장에 실패하면 (예: 저장 공간이 꽉 참) onError(이유)를 부른다
export function startAutosave(onError) {
  let timer = null;

  const saveNow = () => {
    clearTimeout(timer);
    timer = null;
    try {
      localStorage.setItem(storageKey(getRegion().id), JSON.stringify(saveData()));
    } catch (error) {
      // 브라우저가 저장을 막으면 게임은 계속하되, 저장이 안 된다는 걸 화면에 알린다
      onError(`자동 저장에 실패했어요: ${error.message}`);
    }
  };

  subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(saveNow, AUTOSAVE_DELAY_MS);
  });
  // 탭을 닫거나 다른 탭으로 갈 때는 기다리지 않고 바로 저장한다 (흐른 시간까지 담기게)
  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveNow();
  });
}

// 지금 게임을 JSON 파일로 내려받는다. 파일 이름에 지도와 게임 날짜를 넣는다
export function exportToFile() {
  const data = saveData();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `railmap-${data.region}-${data.year}-${String(data.month).padStart(2, '0')}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

// 고른 JSON 파일을 읽어 불러온다. 형식이 틀리면 이유를 담은 에러를 던진다
export async function importFromFile(file) {
  const text = await file.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('JSON 파일이 아니에요. [내보내기]로 받은 파일을 골라주세요.');
  }
  // 샌드박스(돈 무제한)에서 만든 파일은 일반 게임에 불러오지 않는다. 샌드박스도 지을 때마다 자금 숫자가 줄어서
  // 빚 한도 아래로 시작해 곧 파산하거나, 실제 노선망을 공사비 없이 얻게 된다.
  // 실제 노선망 자료·공유 링크 자료(저장한 때 savedAt이 0)도 샌드박스로만 연다. 표시가 없는 예전 파일은 그대로 불러온다
  if (!isSandbox() && (data?.sandbox === true || data?.savedAt === 0)) {
    throw new Error('샌드박스(돈 무제한)에서 만든 저장 파일이라 일반 게임에는 불러올 수 없어요. 시작 화면에서 이 지도의 [샌드박스]를 골라 불러오세요.');
  }
  loadData(data);
}
