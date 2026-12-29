import './style.css';
import * as THREE from 'three';
import type {
  CameraMode,
  LiftData,
  ProgressStats,
  ResortData,
  TechniqueMode,
  TrailData,
  TurnShapeMode,
} from './types/resort';
import { TerrainSystem } from './world/TerrainSystem';
import { ForestAndProps } from './world/ForestAndProps';
import { LiftSystem } from './world/LiftSystem';
import { SkiPhysicsEngine, TurnAnalyzer } from './physics/SkiPhysics';
import { TwinSkierModel } from './skier/TwinSkierModel';
import { SnowEffects } from './skier/SnowEffects';
import { CameraRig } from './skier/CameraRig';
import { SkiAudio } from './audio/SkiAudio';
import { HUD } from './ui/HUD';
import { TrailMapModal } from './ui/TrailMapModal';

const STORAGE_KEY = 'wanlong_twin_ski_stats_v1';

async function loadResortAssets(): Promise<{ resort: ResortData; dem: Float32Array }> {
  const [resortResp, demResp] = await Promise.all([
    fetch('./data/wanlong-resort.json'),
    fetch('./data/wanlong-dem.bin'),
  ]);
  if (!resortResp.ok || !demResp.ok) {
    throw new Error('无法加载万龙地形数据，请先运行 npm run build:data');
  }
  const resort = (await resortResp.json()) as ResortData;
  const demBuf = await demResp.arrayBuffer();
  return { resort, dem: new Float32Array(demBuf) };
}

function loadStats(): ProgressStats {
  const empty: ProgressStats = {
    visitedTrails: new Set(),
    visitedTreeZones: new Set(),
    visitedMogulZones: new Set(),
    comboBadges: new Set(),
    terrainBadges: new Set(),
    totalTurns: 0,
    bestScore: 0,
    topSpeedKmh: 0,
    totalScore: 0,
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    const p = JSON.parse(raw);
    return {
      visitedTrails: new Set(p.visitedTrails ?? []),
      visitedTreeZones: new Set(p.visitedTreeZones ?? []),
      visitedMogulZones: new Set(p.visitedMogulZones ?? []),
      comboBadges: new Set(p.comboBadges ?? []),
      terrainBadges: new Set(p.terrainBadges ?? []),
      totalTurns: p.totalTurns ?? 0,
      bestScore: p.bestScore ?? 0,
      topSpeedKmh: p.topSpeedKmh ?? 0,
      totalScore: p.totalScore ?? 0,
    };
  } catch {
    return empty;
  }
}

function saveStats(stats: ProgressStats): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        visitedTrails: [...stats.visitedTrails],
        visitedTreeZones: [...stats.visitedTreeZones],
        visitedMogulZones: [...stats.visitedMogulZones],
        comboBadges: [...stats.comboBadges],
        terrainBadges: [...stats.terrainBadges],
        totalTurns: stats.totalTurns,
        bestScore: stats.bestScore,
        topSpeedKmh: stats.topSpeedKmh,
        totalScore: stats.totalScore,
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

async function bootstrap(): Promise<void> {
  const app = document.getElementById('app')!;
  const loader = document.createElement('div');
  loader.className = 'loading-screen';
  loader.innerHTML = `
    <h1>崇礼万龙滑雪场 · 双板真实模拟</h1>
    <p>正在加载真实红花梁 Zoom-15 高程与全部 32 条雪道、6 大树林、5 大蘑菇地形…</p>
  `;
  app.appendChild(loader);

  const { resort, dem } = await loadResortAssets();
  const stats = loadStats();

  // Three.js Scene & Renderer
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.domElement.className = 'webgl-canvas';
  app.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#a7ccef');
  scene.fog = new THREE.FogExp2('#c8dff5', 0.00028);

  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.2, 6500);
  const cameraRig = new CameraRig(camera);

  // Crisp sunny Chongli winter lighting
  const hemi = new THREE.HemisphereLight('#e0f2fe', '#7da0c4', 0.92);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight('#fff8eb', 2.05);
  sun.position.set(-180, 240, 130);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 20;
  sun.shadow.camera.far = 750;
  const sc = 130;
  sun.shadow.camera.left = -sc;
  sun.shadow.camera.right = sc;
  sun.shadow.camera.top = sc;
  sun.shadow.camera.bottom = -sc;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  scene.add(sun);
  scene.add(sun.target);

  // Build World
  const terrain = new TerrainSystem(resort, dem);
  scene.add(terrain.group);

  const forestAndProps = new ForestAndProps(resort, terrain.query);
  scene.add(forestAndProps.group);

  const lifts = new LiftSystem(resort, terrain.query);
  scene.add(lifts.group);

  // Physics, Skier & Effects
  const physics = new SkiPhysicsEngine(terrain.query);
  const analyzer = new TurnAnalyzer();
  const skierModel = new TwinSkierModel();
  scene.add(skierModel.root);

  const snowEffects = new SnowEffects();
  scene.add(snowEffects.group);

  const audio = new SkiAudio();

  // State
  let techniqueMode: TechniqueMode = 'carve';
  let turnShapeMode: TurnShapeMode = 'medium';
  let ridingLift: { lift: LiftData; t: number } | null = null;
  let lastSpawn = {
    x: physics.state.x,
    z: physics.state.z,
    yaw: physics.state.skiYaw,
  };

  const keys = new Set<string>();

  const teleportTo = (x: number, z: number, yaw?: number, initSpeed = 7.0) => {
    ridingLift = null;
    hud.setRidingLift(null);
    physics.teleport(x, z, yaw, initSpeed);
    analyzer.reset();
    snowEffects.clearTracks();
    cameraRig.snap(physics.state);
    lastSpawn = { x: physics.state.x, z: physics.state.z, yaw: physics.state.skiYaw };
  };

  const spawnOnTrail = (tr: TrailData, fraction = 0.08) => {
    const i0 = Math.min(tr.points.length - 2, Math.max(0, Math.floor(fraction * (tr.points.length - 1))));
    const a = tr.points[i0];
    const b = tr.points[Math.min(tr.points.length - 1, i0 + 2)];
    const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
    teleportTo(a[0], a[2], yaw, 7.5);
  };

  const spawnOnMogulZone = (zoneId: string) => {
    const mz = resort.mogulZones.find((m) => m.id === zoneId) ?? resort.mogulZones[0];
    if (!mz) return;
    const i0 = Math.min(mz.points.length - 3, 2);
    const a = mz.points[i0];
    const b = mz.points[Math.min(mz.points.length - 1, i0 + 2)];
    const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
    setTechnique('skid');
    setShape('short');
    teleportTo(a[0], a[2], yaw, 6.0);
  };

  const spawnOnTreeZone = (zoneId: string) => {
    const tz = resort.treeZones.find((t) => t.id === zoneId) ?? resort.treeZones[0];
    if (!tz) return;
    const i0 = Math.min(tz.centerline.length - 3, 1);
    const a = tz.centerline[i0];
    const b = tz.centerline[Math.min(tz.centerline.length - 1, i0 + 2)];
    const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
    setTechnique('skid');
    setShape('short');
    teleportTo(a[0], a[2], yaw, 6.2);
  };

  const setTechnique = (mode: TechniqueMode) => {
    techniqueMode = mode;
    hud.setTechUI(mode);
  };

  const setShape = (shape: TurnShapeMode) => {
    turnShapeMode = shape;
    hud.setShapeUI(shape);
  };

  const cycleCamera = () => {
    const order: CameraMode[] = ['chase', 'carve', 'fpv'];
    const next = order[(order.indexOf(cameraRig.mode) + 1) % order.length];
    cameraRig.mode = next;
    skierModel.setVisible(next !== 'fpv');
    hud.setCameraLabel(next);
  };

  const handleQuickSpot = (spotId: string) => {
    if (spotId === 'summit') {
      const s = resort.summitSpawn;
      teleportTo(s[0], s[2], undefined, 6.5);
    } else if (spotId === 'longgong') {
      // Spawn cleanly on the 1:1 聚龙殿雪滩广场 between 1索/2索 side-by-side stations and Julongdian South terrace!
      const hall = resort.buildings.find((b) => b.id === 'julongdian-complex');
      if (hall) {
        const sx = 212;
        const sz = -618;
        const yaw = Math.atan2(hall.center[0] - sx, hall.center[2] - sz);
        setTechnique('skid');
        setShape('medium');
        teleportTo(sx, sz, yaw, 3.0);
      }
    } else if (spotId === 'hailong') {
      const tr = resort.trails.find((t) => t.id === 22);
      if (tr) {
        setTechnique('carve');
        setShape('medium');
        spawnOnTrail(tr, 0.28);
      }
    } else if (spotId === 'jinlong') {
      const tr = resort.trails.find((t) => t.id === 7);
      if (tr) {
        setTechnique('carve');
        setShape('long');
        spawnOnTrail(tr, 0.12);
      }
    } else if (spotId === 'menglong') {
      spawnOnMogulZone('mogul-menglong');
    } else if (spotId === 'dabentou') {
      const tr = resort.trails.find((t) => t.id === 16);
      if (tr) {
        setTechnique('skid');
        setShape('short');
        spawnOnTrail(tr, 0.06);
      }
    } else if (spotId === 'yunlong-tree') {
      spawnOnTreeZone('tree-yunlong-tenglong');
    }
  };

  // Build Trail Map Modal & HUD
  const trailMap = new TrailMapModal(resort, {
    onSelectTrail: (tr) => spawnOnTrail(tr, 0.06),
    onSelectTreeZone: (id) => spawnOnTreeZone(id),
    onSelectMogulZone: (id) => spawnOnMogulZone(id),
    onClose: () => trailMap.hide(),
  }, dem);
  app.appendChild(trailMap.el);

  const hud = new HUD(app, resort, {
    onToggleTech: (m) => setTechnique(m),
    onSelectShape: (s) => setShape(s),
    onQuickSpot: (id) => handleQuickSpot(id),
    onOpenMap: () => trailMap.show(stats, physics.state.x, physics.state.z),
    onCycleCamera: () => cycleCamera(),
    onToggleMute: () => {
      audio.unlock();
      hud.setMuteLabel(audio.toggleMute());
    },
  });
  hud.setCameraLabel('chase');

  // Keyboard Controls
  window.addEventListener('keydown', (e) => {
    audio.unlock();
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab'].includes(code)) {
      e.preventDefault();
    }
    keys.add(code);

    if (code === 'KeyM') {
      if (trailMap.isOpen()) trailMap.hide();
      else trailMap.show(stats, physics.state.x, physics.state.z);
    } else if (code === 'Escape' && trailMap.isOpen()) {
      trailMap.hide();
    } else if (code === 'Tab' || code === 'KeyC') {
      setTechnique(techniqueMode === 'carve' ? 'skid' : 'carve');
    } else if (code === 'Digit1') {
      setShape('short');
    } else if (code === 'Digit2') {
      setShape('medium');
    } else if (code === 'Digit3') {
      setShape('long');
    } else if (code === 'KeyV') {
      cycleCamera();
    } else if (code === 'KeyR') {
      teleportTo(lastSpawn.x, lastSpawn.z, lastSpawn.yaw, 6.5);
    } else if (code === 'KeyE' && !ridingLift) {
      const nearby = lifts.findNearbyBaseStation(physics.state.x, physics.state.z);
      if (nearby) {
        ridingLift = { lift: nearby, t: 0 };
      }
    } else if ((code === 'Space' || code === 'Enter') && ridingLift) {
      const top = ridingLift.lift.top;
      ridingLift = null;
      hud.setRidingLift(null);
      teleportTo(top[0], top[2], undefined, 6.0);
    }
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Expose debug handle for automated checks
  (window as unknown as Record<string, unknown>).__wanlongDebug = {
    resortName: resort.name,
    trailCount: resort.trails.length,
    treeZoneCount: resort.treeZones.length,
    mogulZoneCount: resort.mogulZones.length,
    liftCount: resort.lifts.length,
    getState: () => ({
      x: Math.round(physics.state.x * 10) / 10,
      z: Math.round(physics.state.z * 10) / 10,
      elevM: Math.round(physics.state.elevM * 10) / 10,
      speedKmh: Math.round(physics.state.speedKmh * 10) / 10,
      edgeAngleDeg: Math.round(physics.state.edgeAngleDeg * 10) / 10,
      absSlipDeg: Math.round(physics.state.absSlipDeg * 10) / 10,
      surface: physics.state.surface,
      trail: physics.state.trail?.name ?? null,
      mogulZone: physics.state.mogulZone?.name ?? null,
      treeZone: physics.state.treeZone?.name ?? null,
      techniqueMode,
      turnShapeMode,
    }),
    quickSpot: handleQuickSpot,
    setTechnique,
    setShape,
  };

  // Start player at scenic wide Hailong upper run facing downhill toward the base!
  handleQuickSpot('hailong');

  // Remove loading screen smoothly
  loader.classList.add('fade-out');
  setTimeout(() => loader.remove(), 500);

  // Main Animation Loop
  let lastTs = performance.now();
  let saveTimer = 0;

  const frame = (ts: number) => {
    requestAnimationFrame(frame);
    const dt = Math.min(0.04, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;

    lifts.update(dt);

    if (ridingLift) {
      ridingLift.t += dt * 0.14;
      const l = ridingLift.lift;
      const f = Math.min(1, ridingLift.t);
      const lx = THREE.MathUtils.lerp(l.base[0], l.top[0], f);
      const lz = THREE.MathUtils.lerp(l.base[2], l.top[2], f);
      const ly = terrain.query.sampleBaseHeight(lx, lz) + (l.type === 'gondola' ? 10 : 7);
      camera.position.set(lx - 12, ly + 8, lz - 18);
      camera.lookAt(lx, ly, lz);
      hud.setRidingLift(l, f);
      audio.silence();
      if (f >= 1) {
        const top = l.top;
        ridingLift = null;
        hud.setRidingLift(null);
        teleportTo(top[0], top[2], undefined, 6.0);
      }
      renderer.render(scene, camera);
      return;
    }

    const paused = trailMap.isOpen();
    if (!paused) {
      let steer = 0;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) steer -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) steer += 1;
      const tuck = keys.has('KeyW') || keys.has('ArrowUp');
      const brake = keys.has('KeyS') || keys.has('ArrowDown');
      const absorb = keys.has('Space');

      physics.step(dt, {
        steer,
        tuck,
        brake,
        absorb,
        techniqueMode,
        turnShapeMode,
      });

      const completed = analyzer.update(dt, physics.state, absorb);
      if (completed) {
        stats.totalTurns += 1;
        stats.totalScore += completed.score;
        stats.bestScore = Math.max(stats.bestScore, completed.score);
        stats.comboBadges.add(`${completed.technique}:${completed.shape}`);
        stats.terrainBadges.add(completed.terrain);
        hud.showCompletedTurn(completed);
      }

      // Track visited trails / zones
      if (physics.state.trail) stats.visitedTrails.add(physics.state.trail.id);
      if (physics.state.treeZone) stats.visitedTreeZones.add(physics.state.treeZone.id);
      if (physics.state.mogulZone) stats.visitedMogulZones.add(physics.state.mogulZone.id);
      if (physics.state.speedKmh > stats.topSpeedKmh) stats.topSpeedKmh = physics.state.speedKmh;

      saveTimer += dt;
      if (saveTimer > 5) {
        saveTimer = 0;
        saveStats(stats);
      }

      // Update articulated twin-skier with 4-point exact terrain contact & IK legs
      skierModel.update(physics.state, terrain.query, dt);
      snowEffects.update(dt, physics.state, terrain.query, camera.position);
      cameraRig.update(dt, physics.state, terrain.query);
      audio.update(physics.state);

      // Keep crisp 12cm shadow frustum centered on the skier!
      sun.target.position.set(physics.state.x, physics.state.y, physics.state.z);
      sun.position.set(physics.state.x - 180, physics.state.y + 240, physics.state.z + 130);
      sun.target.updateMatrixWorld();
    } else {
      audio.silence();
    }

    const nearbyLift = lifts.findNearbyBaseStation(physics.state.x, physics.state.z);
    hud.update(dt, physics.state, stats, nearbyLift);
    renderer.render(scene, camera);
  };

  requestAnimationFrame(frame);
}

bootstrap().catch((err) => {
  const app = document.getElementById('app');
  if (app) {
    app.innerHTML = `<div style="padding:40px;color:#fff;background:#0f172a;height:100vh"><h2>启动失败</h2><p>${String(err)}</p></div>`;
  }
  console.error(err);
});
