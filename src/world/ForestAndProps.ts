import * as THREE from 'three';
import type { ResortData } from '../types/resort';
import { TerrainDataQuery } from '../physics/TerrainQuery';
import { LonggongComplex } from './LonggongComplex';

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function pointInPoly2D(px: number, pz: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Renders ~6,000 instanced Chongli larches, alpine rime-frosted pines (>1930m),
 * and silver birches in Wanlong's 6 skiable tree-run glades, plus trail dragon
 * signposts, difficulty boundary poles, safety netting, Honghualiang 2110.3m
 * summit wooden hut, reading space, base lodge, and Shuanglong Hotel.
 */
export class ForestAndProps {
  readonly group = new THREE.Group();
  private readonly query: TerrainDataQuery;
  private readonly resort: ResortData;

  constructor(resort: ResortData, query: TerrainDataQuery) {
    this.resort = resort;
    this.query = query;

    // Build Longgong Hall, Hotel, Skybridge & all mountain landmarks FIRST so OBB colliders
    // are registered before scattering trees and poles (prevents any tree/pole clipping roofs!).
    const complex = new LonggongComplex(resort, query);
    this.group.add(complex.group);

    this.buildForest();
    this.buildTrailSignsAndPoles();
    this.buildZonePortals();
  }

  private buildForest(): void {
    const rng = mulberry32(20261229);
    const b = this.resort.bounds;

    interface TreePlacement {
      x: number;
      y: number;
      z: number;
      scale: number;
      rot: number;
      kind: 'pine' | 'rime' | 'birch';
      registerCollider: boolean;
    }
    const placements: TreePlacement[] = [];
    const placedQuick: { x: number; z: number }[] = [];

    // 1. Skiable glade trees inside all 6 official tree zones (well-spaced 6.5m~11m for twin-ski tree runs!)
    for (const tz of this.resort.treeZones) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const p of tz.polygon) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minZ) minZ = p[1];
        if (p[1] > maxZ) maxZ = p[1];
      }
      const step = tz.treeSpacing;
      for (let gz = minZ; gz <= maxZ; gz += step) {
        for (let gx = minX; gx <= maxX; gx += step) {
          const x = gx + (rng() - 0.5) * step * 0.65;
          const z = gz + (rng() - 0.5) * step * 0.65;
          if (!pointInPoly2D(x, z, tz.polygon)) continue;

          // Never place inside groomed trails, moguls, or right across tree-zone entrance banners!
          const nt = this.query.findNearestTrail(x, z);
          if (nt.trailIdx >= 0 && nt.dist <= nt.halfWidth + 5.5) continue;
          const mog = this.query.sampleMogulOffset(x, z);
          if (mog.zoneIdx >= 0) continue;
          if (Math.hypot(x - tz.entry[0], z - tz.entry[2]) < 14) continue;

          // Keep clean spacing from neighbor trees so skier can weave through
          const y = this.query.sampleBaseHeight(x, z);
          const elev = y + b.elevOffset;
          const kind: TreePlacement['kind'] =
            tz.id.includes('birch')
              ? rng() < 0.7 ? 'birch' : 'pine'
              : elev > 1925
                ? rng() < 0.62 ? 'rime' : 'pine'
                : 'pine';
          const scale = 0.85 + rng() * 0.55;
          placements.push({ x, y, z, scale, rot: rng() * Math.PI * 2, kind, registerCollider: true });
          placedQuick.push({ x, z });
          this.query.registerTree(x, z, 0.55 * scale);
        }
      }
    }

    // 2. Dense scenic mountain forest framing all 32 trails outside the groomed corridors
    const attempts = 9200;
    for (let i = 0; i < attempts && placements.length < 6200; i++) {
      const x = b.minX + 45 + rng() * (b.maxX - b.minX - 90);
      const z = b.minZ + 45 + rng() * (b.maxZ - b.minZ - 90);

      // Avoid groomed trail corridors + generous runoff margin
      const nt = this.query.findNearestTrail(x, z);
      if (nt.trailIdx >= 0 && nt.dist <= nt.halfWidth + 9.0) continue;
      // Avoid mogul ribbons
      if (this.query.sampleMogulOffset(x, z).zoneIdx >= 0) continue;
      // Avoid Longgong plaza, buildings & terraces (zero trees clipping roofs or stairs!)
      if (this.query.isInsideBuildingMargin(x, z, 12.0)) continue;
      if (z < -620 && z > -760 && x > 140 && x < 395) continue;
      // Avoid lift pylon lines (check all multi-vertex lift.points segments!)
      let nearLift = false;
      for (const lift of this.resort.lifts) {
        const lpts = lift.points && lift.points.length >= 2 ? lift.points : [lift.base, lift.top];
        for (let sIdx = 0; sIdx < lpts.length - 1; sIdx++) {
          const ax = lpts[sIdx][0];
          const az = lpts[sIdx][2];
          const bx = lpts[sIdx + 1][0];
          const bz = lpts[sIdx + 1][2];
          const abx = bx - ax;
          const abz = bz - az;
          const len2 = abx * abx + abz * abz;
          if (len2 < 1) continue;
          const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / len2));
          const d = Math.hypot(x - (ax + t * abx), z - (az + t * abz));
          if (d < 11.5) {
            nearLift = true;
            break;
          }
        }
        if (nearLift) break;
      }
      if (nearLift) continue;
      // Don't overcrowd inside designated glades
      if (this.query.findTreeZone(x, z) >= 0) continue;

      const y = this.query.sampleBaseHeight(x, z);
      const elev = y + b.elevOffset;
      const kind: TreePlacement['kind'] =
        elev > 1945 ? (rng() < 0.72 ? 'rime' : 'pine') : rng() < 0.22 ? 'birch' : 'pine';
      const scale = 0.8 + rng() * 0.65;
      placements.push({ x, y, z, scale, rot: rng() * Math.PI * 2, kind, registerCollider: true });
      this.query.registerTree(x, z, 0.55 * scale);
    }

    // Build InstancedMeshes for Trunks & Canopies
    const trunkGeom = new THREE.CylinderGeometry(0.18, 0.34, 4.2, 6);
    trunkGeom.translate(0, 2.1, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4b382a, roughness: 0.92 });
    const birchTrunkMat = new THREE.MeshStandardMaterial({ color: 0xe6e4df, roughness: 0.82 });

    // Build tiered alpine pine & rime silhouettes so forests look lush and natural
    const pineGeo1 = new THREE.ConeGeometry(2.2, 4.6, 7);
    pineGeo1.translate(0, 4.1, 0);
    const pineGeo2 = new THREE.ConeGeometry(1.7, 4.2, 7);
    pineGeo2.translate(0, 6.2, 0);
    const pineGeo3 = new THREE.ConeGeometry(1.15, 3.6, 7);
    pineGeo3.translate(0, 8.0, 0);
    const pineMat = new THREE.MeshStandardMaterial({ color: 0x244938, roughness: 0.88 });
    const rimeMat = new THREE.MeshStandardMaterial({ color: 0xd9e8f5, roughness: 0.78 });

    const birchCrown = new THREE.DodecahedronGeometry(2.05, 0);
    birchCrown.scale(0.85, 1.35, 0.85);
    birchCrown.translate(0, 6.2, 0);
    const birchMat = new THREE.MeshStandardMaterial({ color: 0x5c685c, roughness: 0.86 });

    const pines = placements.filter((p) => p.kind === 'pine');
    const rimes = placements.filter((p) => p.kind === 'rime');
    const birches = placements.filter((p) => p.kind === 'birch');

    const dummy = new THREE.Object3D();

    const fillMultiTier = (list: TreePlacement[], trunkM: THREE.Material, crownGeos: THREE.BufferGeometry[], crownM: THREE.Material) => {
      if (list.length === 0) return;
      const tInst = new THREE.InstancedMesh(trunkGeom, trunkM, list.length);
      const cInsts = crownGeos.map((g) => {
        const ci = new THREE.InstancedMesh(g, crownM, list.length);
        ci.castShadow = true;
        ci.receiveShadow = true;
        return ci;
      });
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        dummy.position.set(p.x, p.y - 0.15, p.z);
        dummy.rotation.set(0, p.rot, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        tInst.setMatrixAt(i, dummy.matrix);
        for (const ci of cInsts) ci.setMatrixAt(i, dummy.matrix);
      }
      tInst.instanceMatrix.needsUpdate = true;
      for (const ci of cInsts) ci.instanceMatrix.needsUpdate = true;
      this.group.add(tInst, ...cInsts);
    };

    fillMultiTier(pines, trunkMat, [pineGeo1, pineGeo2, pineGeo3], pineMat);
    fillMultiTier(rimes, trunkMat, [pineGeo1, pineGeo2, pineGeo3], rimeMat);
    fillMultiTier(birches, birchTrunkMat, [birchCrown], birchMat);
  }

  private createSignTexture(title: string, subtitle: string, bg: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 192;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 192);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, 492, 172);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = 'bold 62px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(title, 256, 98);
    ctx.font = '600 32px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillText(subtitle, 256, 150);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private buildTrailSignsAndPoles(): void {
    const diffHex: Record<string, string> = {
      easy: '#16a34a',
      intermediate: '#2563eb',
      advanced: '#111827',
      expert: '#b91c1c',
    };
    const diffColor: Record<string, number> = {
      easy: 0x22c55e,
      intermediate: 0x3b82f6,
      advanced: 0x1e293b,
      expert: 0xef4444,
    };

    const poleGeom = new THREE.CylinderGeometry(0.06, 0.06, 2.2, 5);
    poleGeom.translate(0, 1.1, 0);
    const signBoardGeom = new THREE.BoxGeometry(2.2, 0.88, 0.12);
    const postGeom = new THREE.CylinderGeometry(0.08, 0.08, 2.7, 6);
    postGeom.translate(0, 1.35, 0);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.7 });

    const poleTransformsByDiff: Record<string, THREE.Matrix4[]> = {
      easy: [],
      intermediate: [],
      advanced: [],
      expert: [],
    };
    const dummy = new THREE.Object3D();

    for (const tr of this.resort.trails) {
      const pts = tr.points;
      if (pts.length < 2) continue;
      // Trail start dragon signboard
      const p0 = pts[0];
      const p1 = pts[1];
      const tx = p1[0] - p0[0];
      const tz = p1[2] - p0[2];
      const L = Math.hypot(tx, tz) || 1;
      const nx = -tz / L;
      const nz = tx / L;
      const sx = p0[0] + nx * (tr.width * 0.42);
      const sz = p0[2] + nz * (tr.width * 0.42);
      const sy = this.query.sampleBaseHeight(sx, sz);

      const post = new THREE.Mesh(postGeom, postMat);
      post.position.set(sx, sy, sz);
      this.group.add(post);

      const tex = this.createSignTexture(
        `${tr.id} ${tr.name}`,
        `${tr.lengthM}m · ${tr.recommendedTech}`,
        diffHex[tr.difficulty] ?? '#2563eb'
      );
      const sign = new THREE.Mesh(
        signBoardGeom,
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 })
      );
      sign.position.set(sx, sy + 2.35, sz);
      sign.rotation.y = Math.atan2(-tx, -tz);
      this.group.add(sign);

      // Edge marker poles spaced along both sides of the trail
      const hw = tr.width * 0.5 + 0.6;
      const stepIdx = Math.max(4, Math.floor(pts.length / 8));
      for (let i = 1; i < pts.length - 1; i += stepIdx) {
        const pa = pts[i - 1];
        const pb = pts[i + 1];
        const dx = pb[0] - pa[0];
        const dz = pb[2] - pa[2];
        const segL = Math.hypot(dx, dz) || 1;
        const pnx = -dz / segL;
        const pnz = dx / segL;
        for (const side of [-1, 1]) {
          const px = pts[i][0] + pnx * hw * side;
          const pz = pts[i][2] + pnz * hw * side;
          if (this.query.isInsideBuildingMargin(px, pz, 4.0)) continue;
          const py = this.query.sampleBaseHeight(px, pz);
          dummy.position.set(px, py - 0.1, pz);
          dummy.rotation.set(0, 0, side * 0.06);
          dummy.scale.setScalar(1);
          dummy.updateMatrix();
          poleTransformsByDiff[tr.difficulty].push(dummy.matrix.clone());
        }
      }
    }

    for (const [diff, mats] of Object.entries(poleTransformsByDiff)) {
      if (mats.length === 0) continue;
      const inst = new THREE.InstancedMesh(
        poleGeom,
        new THREE.MeshStandardMaterial({ color: diffColor[diff], roughness: 0.5 }),
        mats.length
      );
      mats.forEach((m, idx) => inst.setMatrixAt(idx, m));
      inst.instanceMatrix.needsUpdate = true;
      this.group.add(inst);
    }

    // Add orange safety net fence along Dabentou steep edge
    const dabentou = this.resort.trails.find((t) => t.id === 16);
    if (dabentou) {
      const netMat = new THREE.MeshStandardMaterial({
        color: 0xf97316,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        roughness: 0.6,
      });
      for (let i = 0; i < dabentou.points.length - 1; i += 2) {
        const a = dabentou.points[i];
        const b = dabentou.points[Math.min(dabentou.points.length - 1, i + 2)];
        const tx = b[0] - a[0];
        const tz = b[2] - a[2];
        const len = Math.hypot(tx, tz) || 1;
        const nx = -tz / len;
        const nz = tx / len;
        const fx = (a[0] + b[0]) * 0.5 + nx * (dabentou.width * 0.52);
        const fz = (a[2] + b[2]) * 0.5 + nz * (dabentou.width * 0.52);
        const fy = this.query.sampleBaseHeight(fx, fz);
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(len, 2.1), netMat);
        panel.position.set(fx, fy + 1.05, fz);
        panel.rotation.y = Math.atan2(nx, nz);
        this.group.add(panel);
      }
    }
  }

  private buildZonePortals(): void {
    // Highlight entrances to the 6 tree-run glades and 5 mogul zones with 1:1 alpine timber gate frames
    const postGeom = new THREE.CylinderGeometry(0.11, 0.11, 3.8, 6);
    postGeom.translate(0, 1.9, 0);
    const postMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.5 });

    for (const tz of this.resort.treeZones) {
      const [x, , z] = tz.entry;
      const y = this.query.sampleBaseHeight(x, z);
      const tex = this.createSignTexture(`🌲 ${tz.name}`, '树林粉雪区 · 建议搓雪小中弯', '#065f46');
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(5.2, 1.65, 0.16),
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4 })
      );
      board.position.set(x, y + 3.4, z);
      const pL = new THREE.Mesh(postGeom, postMat);
      pL.position.set(x - 2.3, y, z);
      const pR = new THREE.Mesh(postGeom, postMat);
      pR.position.set(x + 2.3, y, z);
      this.group.add(pL, pR, board);
    }

    for (const mz of this.resort.mogulZones) {
      const p0 = mz.points[0];
      const p1 = mz.points[Math.min(mz.points.length - 1, 2)];
      const tx = p1[0] - p0[0];
      const tz = p1[2] - p0[2];
      const len = Math.hypot(tx, tz) || 1;
      const nx = -tz / len;
      const nz = tx / len;
      // Offset sign neatly to the side of the mogul lane so it never blocks the skier or chase camera!
      const sx = p0[0] + nx * (mz.width * 0.5 + 3.2);
      const sz = p0[2] + nz * (mz.width * 0.5 + 3.2);
      const sy = this.query.sampleBaseHeight(sx, sz);
      const tex = this.createSignTexture(`⛰ ${mz.name}`, '立体蘑菇阵 · Space 屈膝吸收', '#9a3412');
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(4.8, 1.55, 0.16),
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4 })
      );
      board.position.set(sx, sy + 3.3, sz);
      board.rotation.y = Math.atan2(-tx, -tz);
      const pL = new THREE.Mesh(postGeom, new THREE.MeshStandardMaterial({ color: 0xea580c }));
      pL.position.set(sx, sy, sz);
      this.group.add(pL, board);
    }
  }
}
