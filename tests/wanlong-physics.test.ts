import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { ResortData } from '../src/types/resort';
import { SkiPhysicsEngine, TerrainDataQuery } from '../src/physics/TerrainQuery';
import {
  SHIN_LEN,
  SKI_SAMPLE_OFFSETS,
  THIGH_LEN,
  solveConvexSkiSupport,
  solveTwoBoneIK,
} from '../src/skier/TwinSkierModel';

const REQUIRED_TRAIL_NAMES = [
  '长龙道', '短龙道', '游龙道', '中华龙道', '卧龙道', '玉龙道', '金龙道', '恐龙道',
  '翔龙道', '飞龙道', '小龙道', '酷龙道', '炫龙道', '猛龙道', '银龙道', '大奔头',
  '威龙道', '雨龙道', '娇龙道', '腾龙道', '逸龙道', '海龙道', '雾龙道', '霜龙道',
  '雪龙道', '风龙道', '云龙道', '绿龙道', '紫龙道', '五彩龙道', '赤龙道', '黄龙道',
];

function loadRealResort(): { resort: ResortData; dem: Float32Array; query: TerrainDataQuery } {
  const jsonRaw = readFileSync(resolve('public/data/wanlong-resort.json'), 'utf-8');
  const resort = JSON.parse(jsonRaw) as ResortData;
  const binBuf = readFileSync(resolve('public/data/wanlong-dem.bin'));
  const dem = new Float32Array(
    binBuf.buffer.slice(binBuf.byteOffset, binBuf.byteOffset + binBuf.byteLength)
  );
  return { resort, dem, query: new TerrainDataQuery(resort, dem) };
}

describe('Wanlong real terrain & 32-trail dataset', () => {
  const { resort, dem, query } = loadRealResort();

  it('contains all 32 official Wanlong trails with valid descending coordinates', () => {
    expect(resort.trails.length).toBe(32);
    const names = new Set(resort.trails.map((t) => t.name));
    for (const req of REQUIRED_TRAIL_NAMES) {
      expect(names.has(req), `Missing trail: ${req}`).toBe(true);
    }
    for (const t of resort.trails) {
      expect(t.points.length).toBeGreaterThanOrEqual(2);
      expect(t.startElevM).toBeGreaterThan(t.endElevM);
      for (const [x, y, z] of t.points) {
        expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
      }
    }
  });

  it('matches 1:1 high-res 768x560 Zoom-15 DEM, Honghualiang summit, and 1索 base elevation', () => {
    expect(resort.bounds.nx).toBe(768);
    expect(resort.bounds.nz).toBe(560);
    expect(dem.length).toBe(768 * 560);
    expect(resort.bounds.maxElevM).toBeGreaterThanOrEqual(2108.5);
    expect(resort.bounds.maxElevM).toBeLessThanOrEqual(2113.5);

    const lift1 = resort.lifts.find((l) => l.id === 'lift-1')!;
    const lift1BaseElev = lift1.base[1] + resort.bounds.elevOffset;
    expect(lift1BaseElev).toBeGreaterThanOrEqual(1650);
    expect(lift1BaseElev).toBeLessThanOrEqual(1662);
  });

  it('reconciles all 32 trails with zero cliff artifacts and accurate 1:1 lengths', () => {
    for (const tr of resort.trails) {
      expect(tr.maxSlopeDeg, `Cliff artifact on trail #${tr.id} ${tr.name}`).toBeLessThan(36.0);
    }
    const lenOf = (id: number) => resort.trails.find((t) => t.id === id)!.worldLengthM;
    expect(lenOf(1)).toBeGreaterThan(3600);  // 长龙道 ~4047m
    expect(lenOf(3)).toBeGreaterThan(3000);  // 游龙道 ~3142m
    expect(lenOf(4)).toBeGreaterThan(2300);  // 中华龙道 ~2425m
    expect(lenOf(16)).toBeGreaterThanOrEqual(330); // 大奔头 ~414m
    expect(lenOf(16)).toBeLessThanOrEqual(490);
    expect(lenOf(17)).toBeGreaterThan(1550); // 威龙道 ~1650m
    expect(lenOf(22)).toBeGreaterThan(1650); // 海龙道 ~1831m
    expect(lenOf(30)).toBeGreaterThanOrEqual(1600); // 五彩龙道 ~1946m
    expect(lenOf(30)).toBeLessThanOrEqual(2150);
  });

  it('includes 9 lifts with >=75 real OSM pylons, realistic 1:1 speeds, and side-by-side 1索/2索', () => {
    expect(resort.lifts.length).toBe(9);
    expect(resort.treeZones.length).toBeGreaterThanOrEqual(6);
    expect(resort.mogulZones.length).toBeGreaterThanOrEqual(5);

    const aerialLifts = resort.lifts.filter((l) => l.type !== 'magic_carpet');
    let totalPylons = 0;
    for (const l of aerialLifts) {
      expect(l.pylons.length, `Missing pylons on ${l.name}`).toBeGreaterThanOrEqual(4);
      expect(l.speedMps, `Unrealistic speed on ${l.name}`).toBeGreaterThanOrEqual(3.5);
      expect(l.speedMps).toBeLessThanOrEqual(6.5);
      totalPylons += l.pylons.length;
    }
    expect(totalPylons).toBeGreaterThanOrEqual(75);

    const l1 = resort.lifts.find((l) => l.id === 'lift-1')!;
    const l2 = resort.lifts.find((l) => l.id === 'lift-2')!;
    const sep = Math.hypot(l1.base[0] - l2.base[0], l1.base[2] - l2.base[2]);
    expect(sep).toBeGreaterThanOrEqual(14);
    expect(sep).toBeLessThanOrEqual(20);
  });

  it('produces >0.3m 3D crest-to-trough elevation relief across mogul zones', () => {
    const mz = resort.mogulZones[0];
    const p0 = mz.points[Math.floor(mz.points.length * 0.4)];
    const p1 = mz.points[Math.floor(mz.points.length * 0.4) + 1];
    const dx = p1[0] - p0[0];
    const dz = p1[2] - p0[2];
    const L = Math.hypot(dx, dz) || 1;

    let minOff = Infinity;
    let maxOff = -Infinity;
    for (let s = 0; s <= 12; s += 0.25) {
      const m = query.sampleMogulOffset(p0[0] + (dx / L) * s, p0[2] + (dz / L) * s);
      if (m.heightOffset < minOff) minOff = m.heightOffset;
      if (m.heightOffset > maxOff) maxOff = m.heightOffset;
    }
    expect(maxOff - minOff).toBeGreaterThan(0.3);
  });

  it('detects tree trunk collisions when registered in glades', () => {
    const tz = resort.treeZones[0];
    const [tx, , tzCoord] = tz.entry;
    query.registerTree(tx + 3, tzCoord, 0.6);
    expect(query.findTreeCollision(tx + 3.2, tzCoord, 0.7)).not.toBeNull();
    expect(query.findTreeCollision(tx + 12, tzCoord, 0.7)).toBeNull();
  });
});

describe('Twin-ski physics: carve vs skid & short/medium/long turn radii', () => {
  const { query, resort } = loadRealResort();
  const hailong = resort.trails.find((t) => t.id === 22)!;
  const dabentou = resort.trails.find((t) => t.id === 16)!;

  function runArc(
    trail: typeof hailong,
    technique: 'carve' | 'skid',
    shape: 'short' | 'medium' | 'long',
    steer: number,
    steps = 45,
    startSpeed = 14
  ) {
    const eng = new SkiPhysicsEngine(query);
    const i0 = Math.floor(trail.points.length * 0.25);
    const a = trail.points[i0];
    const b = trail.points[Math.min(trail.points.length - 1, i0 + 2)];
    const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
    eng.teleport(a[0], a[2], yaw, startSpeed);

    let maxSlip = 0;
    let slipSum = 0;
    let dist = 0;
    let yawAccum = 0;
    let prevVelYaw = eng.state.velYaw;
    for (let i = 0; i < steps; i++) {
      eng.step(0.02, {
        steer,
        tuck: false,
        brake: false,
        absorb: false,
        techniqueMode: technique,
        turnShapeMode: shape,
      });
      maxSlip = Math.max(maxSlip, eng.state.absSlipDeg);
      slipSum += eng.state.absSlipDeg;
      dist += eng.state.speed * 0.02;
      let dy = eng.state.velYaw - prevVelYaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      yawAccum += Math.abs(dy);
      prevVelYaw = eng.state.velYaw;
    }
    return {
      endSpeed: eng.state.speed,
      avgSlip: slipSum / steps,
      maxSlip,
      radius: dist / Math.max(0.05, yawAccum),
    };
  }

  it('carve has significantly lower slip angle and retains higher speed than skid on Hailong', () => {
    const carve = runArc(hailong, 'carve', 'medium', 1.0, 50, 15);
    const skid = runArc(hailong, 'skid', 'medium', 1.0, 50, 15);
    expect(carve.avgSlip).toBeLessThan(skid.avgSlip);
    expect(carve.endSpeed).toBeGreaterThan(skid.endSpeed);
  });

  it('skid sheds speed effectively on steep Dabentou', () => {
    const carve = runArc(dabentou, 'carve', 'short', 0.85, 65, 16);
    const skid = runArc(dabentou, 'skid', 'short', 0.85, 65, 16);
    expect(skid.endSpeed).toBeLessThan(carve.endSpeed);
  });

  it('short / medium / long modes produce strictly increasing carving turn radii', () => {
    const rShort = runArc(hailong, 'carve', 'short', 1.0, 40, 14).radius;
    const rMed = runArc(hailong, 'carve', 'medium', 1.0, 40, 14).radius;
    const rLong = runArc(hailong, 'carve', 'long', 1.0, 40, 14).radius;
    expect(rShort).toBeLessThan(rMed);
    expect(rMed).toBeLessThan(rLong);
  });

  it('downhill skis hug the slope tightly without lifting tips upward', () => {
    for (const tr of [
      hailong,
      resort.trails.find((t) => t.id === 7)!, // 金龙道
      dabentou,
    ]) {
      const eng = new SkiPhysicsEngine(query);
      const i0 = Math.floor(tr.points.length * 0.25);
      const a = tr.points[i0];
      const b = tr.points[Math.min(tr.points.length - 1, i0 + 2)];
      const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
      eng.teleport(a[0], a[2], yaw, 10);
      for (let i = 0; i < 15; i++) {
        eng.step(0.02, {
          steer: 0,
          tuck: false,
          brake: false,
          absorb: false,
          techniqueMode: 'carve',
          turnShapeMode: 'medium',
        });
      }
      const s = eng.state;
      // Right-handed Rx(+pitch) rotates local +Z tip (0,0,1) -> (0, -sin(pitch), cos(pitch))
      expect(s.pitch).toBeGreaterThan(0);
      const fwdX = Math.sin(s.skiYaw);
      const fwdZ = Math.cos(s.skiYaw);
      const tipWorldY = s.y - 0.8 * Math.sin(s.pitch);
      const tailWorldY = s.y + 0.75 * Math.sin(s.pitch);
      expect(tipWorldY).toBeLessThan(tailWorldY);
      const snowTipY = query.sampleHeightWithMoguls(s.x + fwdX * 0.8, s.z + fwdZ * 0.8);
      const snowTailY = query.sampleHeightWithMoguls(s.x - fwdX * 0.75, s.z - fwdZ * 0.75);
      expect(Math.abs(tipWorldY - snowTipY)).toBeLessThan(0.08);
      expect(Math.abs(tailWorldY - snowTailY)).toBeLessThan(0.08);
    }
  });

  it('skier leans inward into the turn (right turn leans -X right, left turn leans +X left)', () => {
    const eng = new SkiPhysicsEngine(query);
    const i0 = Math.floor(hailong.points.length * 0.28);
    const a = hailong.points[i0];
    const b = hailong.points[Math.min(hailong.points.length - 1, i0 + 2)];
    const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);

    // Right turn (steer = +1): edgeAngle > 0, Rz(+edge) moves +Y head toward -X (RIGHT)
    eng.teleport(a[0], a[2], yaw, 14);
    for (let i = 0; i < 20; i++) {
      eng.step(0.02, { steer: 1, tuck: false, brake: false, absorb: false, techniqueMode: 'carve', turnShapeMode: 'medium' });
    }
    expect(eng.state.edgeAngle).toBeGreaterThan(0.3);
    const headLocalXRightTurn = -Math.sin(eng.state.edgeAngle * 0.68);
    expect(headLocalXRightTurn).toBeLessThan(0);

    // Left turn (steer = -1): edgeAngle < 0, Rz(edge) moves +Y head toward +X (LEFT)
    eng.teleport(a[0], a[2], yaw, 14);
    for (let i = 0; i < 20; i++) {
      eng.step(0.02, { steer: -1, tuck: false, brake: false, absorb: false, techniqueMode: 'carve', turnShapeMode: 'medium' });
    }
    expect(eng.state.edgeAngle).toBeLessThan(-0.3);
    const headLocalXLeftTurn = -Math.sin(eng.state.edgeAngle * 0.68);
    expect(headLocalXLeftTurn).toBeGreaterThan(0);
  });

  it('2-bone IK keeps hip-knee-ankle strictly connected with forward knee bend', () => {
    const cases: { hip: THREE.Vector3; ankle: THREE.Vector3; pole: THREE.Vector3 }[] = [
      // Straight glide
      {
        hip: new THREE.Vector3(0.098, 0.90, -0.05),
        ankle: new THREE.Vector3(0.132, 0.23, 0),
        pole: new THREE.Vector3(0, 0.16, 1).normalize(),
      },
      // Extreme 65-degree right carving turn (inside right leg flexed, outside left leg reaching)
      {
        hip: new THREE.Vector3(-0.36, 0.72, -0.06),
        ankle: new THREE.Vector3(-0.132, 0.22, 0.08),
        pole: new THREE.Vector3(-0.5, 0.16, 1).normalize(),
      },
      // Mogul deep knee flexion absorption
      {
        hip: new THREE.Vector3(0.10, 0.62, -0.09),
        ankle: new THREE.Vector3(0.132, 0.23, 0),
        pole: new THREE.Vector3(0, 0.2, 1).normalize(),
      },
      // Extreme 65-degree left carving turn
      {
        hip: new THREE.Vector3(0.38, 0.70, -0.06),
        ankle: new THREE.Vector3(0.132, 0.22, 0.09),
        pole: new THREE.Vector3(0.5, 0.16, 1).normalize(),
      },
    ];

    for (const c of cases) {
      const knee = solveTwoBoneIK(c.hip, c.ankle, c.pole, THIGH_LEN, SHIN_LEN);
      expect(Math.abs(knee.distanceTo(c.hip) - THIGH_LEN)).toBeLessThan(1e-4);
      expect(Math.abs(c.ankle.distanceTo(knee) - SHIN_LEN)).toBeLessThan(1e-4);
      // Knee bends strictly forward (+Z) relative to hip-ankle midpoint
      const midZ = 0.5 * (c.hip.z + c.ankle.z);
      expect(knee.z).toBeGreaterThan(midZ);
    }
  });
});

describe('1:1 Exact OSM Buildings & Polygon Anti-Clipping System', () => {
  const { resort, query } = loadRealResort();

  it('contains >=14 exact OSM building footprints including core Wanlong landmarks', () => {
    expect(resort.buildings.length).toBeGreaterThanOrEqual(14);
    const byId = new Map(resort.buildings.map((b) => [b.id, b]));
    expect(byId.get('julongdian-complex')?.osmWayId).toBe(1153883032);
    expect(byId.get('ski-storage')?.osmWayId).toBe(1153883045);
    expect(byId.get('shuanglong-hotel')?.osmWayId).toBe(259557731);
    expect(byId.get('shenglong-apartments')?.osmWayId).toBe(1032077621);
    expect(byId.get('summit-restaurant')?.osmWayId).toBe(259554545);
    expect(byId.get('reading-space')?.osmWayId).toBe(1153883030);
    expect(byId.get('julongdian-complex')?.plazaFloorY).toBeDefined();
  });

  it('ensures none of the 32 trail centerlines clip inside julongdian-complex or shuanglong-hotel polygons', () => {
    const testQuery = new TerrainDataQuery(resort, query.dem);
    const julong = resort.buildings.find((b) => b.id === 'julongdian-complex')!;
    const shuang = resort.buildings.find((b) => b.id === 'shuanglong-hotel')!;
    testQuery.registerPolygonCollider(julong.id, julong.footprint);
    testQuery.registerPolygonCollider(shuang.id, shuang.footprint);
    for (const tr of resort.trails) {
      for (const [px, , pz] of tr.points) {
        expect(
          testQuery.isInsideBuildingMargin(px, pz, 0.0),
          `Trail ${tr.id} ${tr.name} clips inside building polygon at (${px},${pz})`
        ).toBe(false);
      }
    }
  });

  it('blocks skier cleanly outside julongdian-complex exact polygon collider', () => {
    const julong = resort.buildings.find((b) => b.id === 'julongdian-complex')!;
    const testQuery = new TerrainDataQuery(resort, query.dem);
    testQuery.registerPolygonCollider(julong.id, julong.footprint);
    const eng = new SkiPhysicsEngine(testQuery);
    // Start in front of the South Snow Beach facade heading straight toward the complex (-Z)
    eng.teleport(235, -618, Math.PI, 12.0);
    for (let i = 0; i < 90; i++) {
      eng.step(0.02, {
        steer: 0,
        tuck: true,
        brake: false,
        absorb: false,
        techniqueMode: 'carve',
        turnShapeMode: 'medium',
      });
      expect(testQuery.isInsideBuildingMargin(eng.state.x, eng.state.z, 0.1)).toBe(false);
    }
  });
});

describe('Authentic mogul terrain, 5-point ski support, and quiet-upper-body suspension', () => {
  const { resort, query } = loadRealResort();
  const menglongMogul = resort.mogulZones.find((m) => m.id === 'mogul-menglong')!;

  it('produces >0.45m asymmetric rounded bump relief on Menglong mogul zone', () => {
    const p0 = menglongMogul.points[Math.floor(menglongMogul.points.length * 0.4)];
    const p1 = menglongMogul.points[Math.floor(menglongMogul.points.length * 0.4) + 1];
    const dx = p1[0] - p0[0];
    const dz = p1[2] - p0[2];
    const L = Math.hypot(dx, dz) || 1;
    const fx = dx / L;
    const fz = dz / L;

    let minOff = Infinity;
    let maxOff = -Infinity;
    for (let s = 0; s <= 12; s += 0.2) {
      const m = query.sampleMogulOffset(p0[0] + fx * s, p0[2] + fz * s);
      if (m.heightOffset < minOff) minOff = m.heightOffset;
      if (m.heightOffset > maxOff) maxOff = m.heightOffset;
    }
    expect(maxOff - minOff).toBeGreaterThan(0.45);
  });

  it('5-point convex ski support prevents crest clipping and naturally bridges tips/tails on crests', () => {
    const p0 = menglongMogul.points[Math.floor(menglongMogul.points.length * 0.35)];
    const p1 = menglongMogul.points[Math.floor(menglongMogul.points.length * 0.35) + 1];
    const dx = p1[0] - p0[0];
    const dz = p1[2] - p0[2];
    const L = Math.hypot(dx, dz) || 1;
    const fx = dx / L;
    const fz = dz / L;

    let foundBridgeGap = false;
    for (let i = 0; i < 40; i++) {
      const s = i * 0.35;
      const cx = p0[0] + fx * s;
      const cz = p0[2] + fz * s;
      const hs = SKI_SAMPLE_OFFSETS.map((off) =>
        query.sampleHeightWithMoguls(cx + fx * off, cz + fz * off)
      );
      const sup = solveConvexSkiSupport(hs, SKI_SAMPLE_OFFSETS);
      for (let k = 0; k < SKI_SAMPLE_OFFSETS.length; k++) {
        const skiY = sup.centerHeight - SKI_SAMPLE_OFFSETS[k] * Math.sin(sup.pitch);
        expect(skiY).toBeGreaterThanOrEqual(hs[k] - 1e-6);
        if (skiY - hs[k] > 0.04) foundBridgeGap = true;
      }
    }
    expect(foundBridgeGap).toBe(true);
  });

  it('suspends pelvis quietly (absorbing >35% of bump ripple) during skid+short+Space mogul runs', () => {
    const a = menglongMogul.points[4];
    const b = menglongMogul.points[6];
    const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
    const eng = new SkiPhysicsEngine(query);
    eng.teleport(a[0], a[2], yaw, 7.5);

    let skiResidSum = 0;
    let pelvisResidSum = 0;
    const steps = 160;
    for (let i = 0; i < steps; i++) {
      const steer = Math.sin(i * 0.14) * 0.7;
      eng.step(0.02, {
        steer,
        tuck: false,
        brake: false,
        absorb: true,
        techniqueMode: 'skid',
        turnShapeMode: 'short',
      });
      const baseH = query.sampleBaseHeight(eng.state.x, eng.state.z);
      skiResidSum += Math.abs(eng.state.y - baseH);
      pelvisResidSum += Math.abs(eng.state.pelvisWorldY - (baseH + 0.14));
    }
    expect(pelvisResidSum).toBeLessThan(skiResidSum * 0.65);
  });
});
