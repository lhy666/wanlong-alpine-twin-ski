import type {
  ResortData,
  SkierState,
  SkiInput,
  TerrainSample,
  TurnShapeMode,
} from '../types/resort';

export interface TreeObstacle {
  x: number;
  z: number;
  radius: number;
}

export interface BuildingCollider {
  id: string;
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  yaw: number;
  cosY: number;
  sinY: number;
  floorY: number;
  roofY: number;
}

export interface PolygonBuildingCollider {
  id: string;
  poly: [number, number][];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  floorY: number;
  roofY: number;
}

interface SegRef {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  len: number;
  cumStart: number;
  trailIdx: number;
  halfWidth: number;
}

interface MogulSegRef {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  len: number;
  cumStart: number;
  zoneIdx: number;
  halfWidth: number;
}

const CELL_SIZE = 16;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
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

function ptSegProject(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { dist: number; t: number; signedSide: number } {
  const abx = bx - ax;
  const abz = bz - az;
  const len2 = abx * abx + abz * abz;
  if (len2 < 1e-8) {
    return { dist: Math.hypot(px - ax, pz - az), t: 0, signedSide: 0 };
  }
  const t = clamp(((px - ax) * abx + (pz - az) * abz) / len2, 0, 1);
  const cx = ax + t * abx;
  const cz = az + t * abz;
  const dx = px - cx;
  const dz = pz - cz;
  const len = Math.sqrt(len2);
  // Right-hand side normal of segment direction (tx, tz) is (-tz, tx)
  const signedSide = (dx * -abz + dz * abx) / len;
  return { dist: Math.hypot(dx, dz), t, signedSide };
}

/**
 * Pure simulation core shared by both the 3D TerrainSystem and headless Vitest tests.
 * Provides exact bilinear DEM sampling, spatial hash lookup of all 32 trails,
 * 5 real 3D mogul wave zones, 6 tree-run zones, and registered tree trunk colliders.
 */
export class TerrainDataQuery {
  readonly resort: ResortData;
  readonly dem: Float32Array;
  private readonly nx: number;
  private readonly nz: number;
  private readonly minX: number;
  private readonly maxX: number;
  private readonly minZ: number;
  private readonly maxZ: number;
  private readonly dxGrid: number;
  private readonly dzGrid: number;

  private readonly trailGrid = new Map<number, number[]>();
  private readonly trailSegs: SegRef[] = [];

  private readonly mogulGrid = new Map<number, number[]>();
  private readonly mogulSegs: MogulSegRef[] = [];

  private readonly treeGrid = new Map<number, TreeObstacle[]>();
  readonly buildingColliders: BuildingCollider[] = [];
  readonly polygonColliders: PolygonBuildingCollider[] = [];
  private readonly gridCols: number;
  private readonly gridRows: number;

  constructor(resort: ResortData, dem: Float32Array) {
    this.resort = resort;
    this.dem = dem;
    const b = resort.bounds;
    this.nx = b.nx;
    this.nz = b.nz;
    this.minX = b.minX;
    this.maxX = b.maxX;
    this.minZ = b.minZ;
    this.maxZ = b.maxZ;
    this.dxGrid = (this.maxX - this.minX) / (this.nx - 1);
    this.dzGrid = (this.maxZ - this.minZ) / (this.nz - 1);

    this.gridCols = Math.ceil((this.maxX - this.minX) / CELL_SIZE) + 2;
    this.gridRows = Math.ceil((this.maxZ - this.minZ) / CELL_SIZE) + 2;

    this.buildTrailSpatialIndex();
    this.buildMogulSpatialIndex();
  }

  private cellKey(cx: number, cz: number): number {
    return cz * 10000 + cx;
  }

  private worldToCell(x: number, z: number): [number, number] {
    return [
      clamp(Math.floor((x - this.minX) / CELL_SIZE), 0, this.gridCols - 1),
      clamp(Math.floor((z - this.minZ) / CELL_SIZE), 0, this.gridRows - 1),
    ];
  }

  private buildTrailSpatialIndex(): void {
    for (let ti = 0; ti < this.resort.trails.length; ti++) {
      const tr = this.resort.trails[ti];
      const hw = tr.width * 0.5;
      let cum = 0;
      for (let i = 0; i < tr.points.length - 1; i++) {
        const a = tr.points[i];
        const b = tr.points[i + 1];
        const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
        const segIdx = this.trailSegs.length;
        this.trailSegs.push({
          ax: a[0],
          az: a[2],
          bx: b[0],
          bz: b[2],
          len,
          cumStart: cum,
          trailIdx: ti,
          halfWidth: hw,
        });
        cum += len;
        const pad = hw + 22;
        const [c0x, c0z] = this.worldToCell(Math.min(a[0], b[0]) - pad, Math.min(a[2], b[2]) - pad);
        const [c1x, c1z] = this.worldToCell(Math.max(a[0], b[0]) + pad, Math.max(a[2], b[2]) + pad);
        for (let cz = c0z; cz <= c1z; cz++) {
          for (let cx = c0x; cx <= c1x; cx++) {
            const k = this.cellKey(cx, cz);
            let arr = this.trailGrid.get(k);
            if (!arr) {
              arr = [];
              this.trailGrid.set(k, arr);
            }
            arr.push(segIdx);
          }
        }
      }
    }
  }

  private buildMogulSpatialIndex(): void {
    for (let zi = 0; zi < this.resort.mogulZones.length; zi++) {
      const mz = this.resort.mogulZones[zi];
      const hw = mz.width * 0.5;
      let cum = 0;
      for (let i = 0; i < mz.points.length - 1; i++) {
        const a = mz.points[i];
        const b = mz.points[i + 1];
        const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
        const segIdx = this.mogulSegs.length;
        this.mogulSegs.push({
          ax: a[0],
          az: a[2],
          bx: b[0],
          bz: b[2],
          len,
          cumStart: cum,
          zoneIdx: zi,
          halfWidth: hw,
        });
        cum += len;
        const pad = hw + 6;
        const [c0x, c0z] = this.worldToCell(Math.min(a[0], b[0]) - pad, Math.min(a[2], b[2]) - pad);
        const [c1x, c1z] = this.worldToCell(Math.max(a[0], b[0]) + pad, Math.max(a[2], b[2]) + pad);
        for (let cz = c0z; cz <= c1z; cz++) {
          for (let cx = c0x; cx <= c1x; cx++) {
            const k = this.cellKey(cx, cz);
            let arr = this.mogulGrid.get(k);
            if (!arr) {
              arr = [];
              this.mogulGrid.set(k, arr);
            }
            arr.push(segIdx);
          }
        }
      }
    }
  }

  registerTree(x: number, z: number, radius: number): void {
    const [cx, cz] = this.worldToCell(x, z);
    const k = this.cellKey(cx, cz);
    let arr = this.treeGrid.get(k);
    if (!arr) {
      arr = [];
      this.treeGrid.set(k, arr);
    }
    arr.push({ x, z, radius });
  }

  registerBuildingCollider(
    id: string,
    cx: number,
    cz: number,
    halfW: number,
    halfD: number,
    yaw = 0,
    floorY = 0,
    roofY = 20
  ): void {
    this.buildingColliders.push({
      id,
      cx,
      cz,
      halfW,
      halfD,
      yaw,
      cosY: Math.cos(yaw),
      sinY: Math.sin(yaw),
      floorY,
      roofY,
    });
  }

  registerPolygonCollider(
    id: string,
    poly: [number, number][],
    floorY = 0,
    roofY = 25
  ): void {
    if (poly.length < 3) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const px = poly[i][0];
      const pz = poly[i][1];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    this.polygonColliders.push({ id, poly, minX, maxX, minZ, maxZ, floorY, roofY });
  }

  private closestPointOnPolygon(
    x: number,
    z: number,
    poly: [number, number][]
  ): { minDist: number; qx: number; qz: number; nx: number; nz: number } {
    let minDist = Infinity;
    let qx = poly[0][0];
    let qz = poly[0][1];
    let outNx = 0;
    let outNz = 1;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      const abx = b[0] - a[0];
      const abz = b[1] - a[1];
      const len2 = abx * abx + abz * abz;
      const t = len2 > 1e-8 ? clamp(((x - a[0]) * abx + (z - a[1]) * abz) / len2, 0, 1) : 0;
      const cx = a[0] + t * abx;
      const cz = a[1] + t * abz;
      const dx = x - cx;
      const dz = z - cz;
      const d = Math.hypot(dx, dz);
      if (d < minDist) {
        minDist = d;
        qx = cx;
        qz = cz;
        const eLen = Math.sqrt(len2) || 1;
        // Candidate outward normal (perpendicular to edge)
        outNx = abz / eLen;
        outNz = -abx / eLen;
      }
    }
    return { minDist, qx, qz, nx: outNx, nz: outNz };
  }

  isInsideBuildingMargin(x: number, z: number, margin = 0): boolean {
    for (let i = 0; i < this.buildingColliders.length; i++) {
      const b = this.buildingColliders[i];
      const dx = x - b.cx;
      const dz = z - b.cz;
      // Rotate world offset into OBB local frame (inverse of Ry(yaw))
      const lx = dx * b.cosY - dz * b.sinY;
      const lz = dx * b.sinY + dz * b.cosY;
      if (Math.abs(lx) <= b.halfW + margin && Math.abs(lz) <= b.halfD + margin) {
        return true;
      }
    }
    for (let i = 0; i < this.polygonColliders.length; i++) {
      const p = this.polygonColliders[i];
      if (x < p.minX - margin || x > p.maxX + margin || z < p.minZ - margin || z > p.maxZ + margin) {
        continue;
      }
      if (pointInPoly2D(x, z, p.poly)) return true;
      if (margin > 0) {
        const cp = this.closestPointOnPolygon(x, z, p.poly);
        if (cp.minDist <= margin) return true;
      }
    }
    return false;
  }

  resolveBuildingCollision(
    x: number,
    z: number,
    radius: number
  ): { x: number; z: number; nx: number; nz: number; hit: boolean } {
    let px = x;
    let pz = z;
    let outNx = 0;
    let outNz = 0;
    let hitAny = false;

    for (let i = 0; i < this.buildingColliders.length; i++) {
      const b = this.buildingColliders[i];
      const dx = px - b.cx;
      const dz = pz - b.cz;
      const lx = dx * b.cosY - dz * b.sinY;
      const lz = dx * b.sinY + dz * b.cosY;
      const limX = b.halfW + radius;
      const limZ = b.halfD + radius;
      if (Math.abs(lx) < limX && Math.abs(lz) < limZ) {
        const penX = limX - Math.abs(lx);
        const penZ = limZ - Math.abs(lz);
        let nlx = 0;
        let nlz = 0;
        let newLx = lx;
        let newLz = lz;
        if (penX < penZ) {
          nlx = lx >= 0 ? 1 : -1;
          newLx = nlx * limX;
        } else {
          nlz = lz >= 0 ? 1 : -1;
          newLz = nlz * limZ;
        }
        // Rotate pushed position & normal back to world coordinates
        px = b.cx + newLx * b.cosY + newLz * b.sinY;
        pz = b.cz - newLx * b.sinY + newLz * b.cosY;
        outNx = nlx * b.cosY + nlz * b.sinY;
        outNz = -nlx * b.sinY + nlz * b.cosY;
        hitAny = true;
      }
    }

    for (let i = 0; i < this.polygonColliders.length; i++) {
      const p = this.polygonColliders[i];
      if (px < p.minX - radius || px > p.maxX + radius || pz < p.minZ - radius || pz > p.maxZ + radius) {
        continue;
      }
      const inside = pointInPoly2D(px, pz, p.poly);
      const cp = this.closestPointOnPolygon(px, pz, p.poly);
      if (inside) {
        // Ensure normal points outward from polygon interior
        let enx = cp.nx;
        let enz = cp.nz;
        if (pointInPoly2D(cp.qx + enx * 0.15, cp.qz + enz * 0.15, p.poly)) {
          enx = -enx;
          enz = -enz;
        }
        px = cp.qx + enx * radius;
        pz = cp.qz + enz * radius;
        outNx = enx;
        outNz = enz;
        hitAny = true;
      } else if (cp.minDist < radius) {
        const d = cp.minDist;
        let enx = cp.nx;
        let enz = cp.nz;
        if (d > 1e-5) {
          enx = (px - cp.qx) / d;
          enz = (pz - cp.qz) / d;
        } else if (pointInPoly2D(cp.qx + enx * 0.15, cp.qz + enz * 0.15, p.poly)) {
          enx = -enx;
          enz = -enz;
        }
        px = cp.qx + enx * radius;
        pz = cp.qz + enz * radius;
        outNx = enx;
        outNz = enz;
        hitAny = true;
      }
    }
    return { x: px, z: pz, nx: outNx, nz: outNz, hit: hitAny };
  }

  findTreeCollision(x: number, z: number, skierRadius: number): TreeObstacle | null {
    const [cx, cz] = this.worldToCell(x, z);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = this.treeGrid.get(this.cellKey(cx + dx, cz + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const tree = arr[i];
          const minD = tree.radius + skierRadius;
          const d2 = (x - tree.x) * (x - tree.x) + (z - tree.z) * (z - tree.z);
          if (d2 < minD * minD) return tree;
        }
      }
    }
    return null;
  }

  sampleBaseHeight(x: number, z: number): number {
    const u = clamp((x - this.minX) / this.dxGrid, 0, this.nx - 1.001);
    const v = clamp((z - this.minZ) / this.dzGrid, 0, this.nz - 1.001);
    const ix = Math.floor(u);
    const iz = Math.floor(v);
    const fx = u - ix;
    const fz = v - iz;
    const row0 = iz * this.nx;
    const row1 = row0 + this.nx;
    const h00 = this.dem[row0 + ix];
    const h10 = this.dem[row0 + ix + 1];
    const h01 = this.dem[row1 + ix];
    const h11 = this.dem[row1 + ix + 1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
  }

  sampleMogulOffset(x: number, z: number): {
    heightOffset: number;
    crestFactor: number;
    zoneIdx: number;
    weight: number;
  } {
    const [cx, cz] = this.worldToCell(x, z);
    const arr = this.mogulGrid.get(this.cellKey(cx, cz));
    if (!arr) return { heightOffset: 0, crestFactor: 0, zoneIdx: -1, weight: 0 };

    let bestDist = Infinity;
    let bestSeg: MogulSegRef | null = null;
    let bestT = 0;
    let bestSide = 0;

    for (let i = 0; i < arr.length; i++) {
      const seg = this.mogulSegs[arr[i]];
      const proj = ptSegProject(x, z, seg.ax, seg.az, seg.bx, seg.bz);
      if (proj.dist <= seg.halfWidth + 2.0 && proj.dist < bestDist) {
        bestDist = proj.dist;
        bestSeg = seg;
        bestT = proj.t;
        bestSide = proj.signedSide;
      }
    }

    if (!bestSeg) return { heightOffset: 0, crestFactor: 0, zoneIdx: -1, weight: 0 };

    const mz = this.resort.mogulZones[bestSeg.zoneIdx];
    const edgeNorm = clamp(1 - bestDist / (bestSeg.halfWidth + 0.5), 0, 1);
    // Smooth feather on sides so entering/exiting moguls feels natural
    const w = edgeNorm < 0.35 ? (edgeNorm / 0.35) ** 2 * (3 - 2 * (edgeNorm / 0.35)) : 1.0;

    const u = bestSeg.cumStart + bestT * bestSeg.len;
    const v = bestSide;
    const isZipper = mz.id.includes('zipper');
    // Authentic staggered asymmetric mogul bumps:
    // - Steep uphill impact face (positive uPhase distortion)
    // - Gentle downhill exit face
    // - Rounded convex domes (+1) separated by wide smooth U-shaped skiable troughs (-0.78)
    const uBase = (Math.PI * 2 * u) / mz.wavelengthU;
    const uPhase = uBase + 0.28 * Math.sin(uBase);
    const rowShift = isZipper ? 0 : 0.35 * Math.sin(u * 0.37);
    const vPhase = (Math.PI * 2 * v) / mz.wavelengthV + rowShift;
    const raw = Math.sin(uPhase) * Math.cos(vPhase);
    const dome = raw >= 0 ? Math.pow(raw, 0.82) : -0.78 * Math.pow(-raw, 0.75);

    // Slight positive bias so trough bottoms rest cleanly on base DEM mesh
    const heightOffset = w * mz.amplitude * (dome + 0.62);
    return {
      heightOffset,
      crestFactor: clamp(dome, -1, 1),
      zoneIdx: bestSeg.zoneIdx,
      weight: w,
    };
  }

  sampleHeightWithMoguls(x: number, z: number): number {
    return this.sampleBaseHeight(x, z) + this.sampleMogulOffset(x, z).heightOffset;
  }

  findNearestTrail(x: number, z: number): { trailIdx: number; dist: number; halfWidth: number } {
    const [cx, cz] = this.worldToCell(x, z);
    const arr = this.trailGrid.get(this.cellKey(cx, cz));
    if (!arr) return { trailIdx: -1, dist: 999, halfWidth: 0 };

    let bestScore = Infinity;
    let bestTrail = -1;
    let bestDist = 999;
    let bestHw = 0;

    for (let i = 0; i < arr.length; i++) {
      const seg = this.trailSegs[arr[i]];
      const proj = ptSegProject(x, z, seg.ax, seg.az, seg.bx, seg.bz);
      // Favor actually being inside a trail's width
      const normalized = proj.dist / Math.max(1, seg.halfWidth);
      if (normalized < bestScore) {
        bestScore = normalized;
        bestTrail = seg.trailIdx;
        bestDist = proj.dist;
        bestHw = seg.halfWidth;
      }
    }
    return { trailIdx: bestTrail, dist: bestDist, halfWidth: bestHw };
  }

  findTreeZone(x: number, z: number): number {
    for (let i = 0; i < this.resort.treeZones.length; i++) {
      if (pointInPoly2D(x, z, this.resort.treeZones[i].polygon)) {
        return i;
      }
    }
    return -1;
  }

  sampleTerrain(x: number, z: number): TerrainSample {
    const mog = this.sampleMogulOffset(x, z);
    const eps = mog.zoneIdx >= 0 ? 0.55 : 1.6;
    const h = this.sampleBaseHeight(x, z) + mog.heightOffset;
    const hx = this.sampleHeightWithMoguls(x + eps, z) - this.sampleHeightWithMoguls(x - eps, z);
    const hz = this.sampleHeightWithMoguls(x, z + eps) - this.sampleHeightWithMoguls(x, z - eps);
    const dhdx = hx / (2 * eps);
    const dhdz = hz / (2 * eps);
    const invLen = 1 / Math.hypot(dhdx, 1, dhdz);
    const normalX = -dhdx * invLen;
    const normalY = invLen;
    const normalZ = -dhdz * invLen;

    const slopeDeg = (Math.acos(clamp(normalY, -1, 1)) * 180) / Math.PI;

    // Horizontal fall line points downhill (direction of -grad h)
    const gLen = Math.hypot(dhdx, dhdz);
    const fallLineX = gLen > 1e-4 ? -dhdx / gLen : 0;
    const fallLineZ = gLen > 1e-4 ? -dhdz / gLen : -1;

    const nearestTrail = this.findNearestTrail(x, z);
    const trail = nearestTrail.trailIdx >= 0 ? this.resort.trails[nearestTrail.trailIdx] : null;
    const onGroomed = trail !== null && nearestTrail.dist <= nearestTrail.halfWidth + 2.5;
    const treeZoneIdx = this.findTreeZone(x, z);
    const treeZone = treeZoneIdx >= 0 ? this.resort.treeZones[treeZoneIdx] : null;
    const mogulZone = mog.zoneIdx >= 0 && mog.weight > 0.12 ? this.resort.mogulZones[mog.zoneIdx] : null;

    let surface: TerrainSample['surface'] = 'offpiste';
    if (mogulZone) {
      surface = 'mogul';
    } else if (onGroomed) {
      surface = 'groomed';
    } else if (treeZone) {
      surface = 'tree';
    }

    return {
      height: h,
      normalX,
      normalY,
      normalZ,
      slopeDeg,
      fallLineX,
      fallLineZ,
      surface,
      trail: onGroomed ? trail : null,
      trailDist: nearestTrail.dist,
      mogulZone,
      mogulHeight: mog.heightOffset,
      mogulCrestFactor: mog.crestFactor,
      treeZone,
    };
  }
}

export interface TurnShapeParams {
  label: string;
  sidecutRadiusM: number;
  edgeRateRad: number;
  maxCarveEdgeDeg: number;
  maxSkidEdgeDeg: number;
  skidYawRateRad: number;
  upperBodySep: number; // 0 = aligned with skis, 1 = locked to fall line
  idealRadiusMin: number;
  idealRadiusMax: number;
}

export const TURN_SHAPE_CONFIG: Record<TurnShapeMode, TurnShapeParams> = {
  short: {
    label: '小弯',
    sidecutRadiusM: 10.5,
    edgeRateRad: 5.4,
    maxCarveEdgeDeg: 60,
    maxSkidEdgeDeg: 44,
    skidYawRateRad: 3.15,
    upperBodySep: 0.85,
    idealRadiusMin: 3.5,
    idealRadiusMax: 11.5,
  },
  medium: {
    label: '中弯',
    sidecutRadiusM: 16.5,
    edgeRateRad: 3.8,
    maxCarveEdgeDeg: 64,
    maxSkidEdgeDeg: 38,
    skidYawRateRad: 2.1,
    upperBodySep: 0.48,
    idealRadiusMin: 11.5,
    idealRadiusMax: 20.5,
  },
  long: {
    label: '大弯',
    sidecutRadiusM: 25.5,
    edgeRateRad: 2.55,
    maxCarveEdgeDeg: 68,
    maxSkidEdgeDeg: 33,
    skidYawRateRad: 1.38,
    upperBodySep: 0.18,
    idealRadiusMin: 20.5,
    idealRadiusMax: 48.0,
  },
};

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function approach(cur: number, target: number, maxDelta: number): number {
  if (cur < target) return Math.min(cur + maxDelta, target);
  return Math.max(cur - maxDelta, target);
}

/**
 * Pure twin-ski (alpine carving & skidding) physics engine.
 * - `carve`: High edge angle locks velocity onto ski tangent, pure sidecut geometry turn, minimal longitudinal scrub, high G.
 * - `skid`: Controlled yaw lead creates slip angle (attack angle) that shears snow laterally, shedding speed on steep faces (Dabentou/Huanglong)
 *           and enabling pivotable absorption on moguls & trees.
 */
export class SkiPhysicsEngine {
  readonly query: TerrainDataQuery;
  readonly state: SkierState;
  private startY = 0;
  private prevEdgeSign = 0;
  private prevCrest = 0;
  private prevBaseSlopeY = 0;

  constructor(query: TerrainDataQuery) {
    this.query = query;
    const spawn = query.resort.summitSpawn;
    const t = query.sampleTerrain(spawn[0], spawn[2]);
    this.startY = t.height;
    const yaw = Math.atan2(t.fallLineX, t.fallLineZ);

    this.state = {
      x: spawn[0],
      y: t.height,
      z: spawn[2],
      vx: t.fallLineX * 5,
      vy: 0,
      vz: t.fallLineZ * 5,
      speed: 5,
      speedKmh: 18,
      skiYaw: yaw,
      velYaw: yaw,
      edgeAngle: 0,
      edgeAngleDeg: 0,
      slipAngleDeg: 0,
      absSlipDeg: 0,
      gForce: 1.0,
      kneeFlex: 0.25,
      upperBodyYawOffset: 0,
      angulation: 0,
      stability: 100,
      isAirborne: false,
      isBraking: false,
      polePlantSide: 0,
      polePlantTimer: 0,
      pitch: 0,
      rollLeft: 0,
      rollRight: 0,
      yawRate: 0,
      doublePolePhase: 0,
      isTucking: false,
      unweightPulse: 0,
      pelvisWorldY: t.height,
      mogulStanceProgress: 0,
      crestPivotActive: false,
      surface: t.surface,
      slopeDeg: t.slopeDeg,
      elevM: t.height + query.resort.bounds.elevOffset,
      trail: t.trail,
      mogulZone: t.mogulZone,
      treeZone: t.treeZone,
      collisionCooldown: 0,
      distanceM: 0,
      verticalM: 0,
      runTimeSec: 0,
      hitFlash: 0,
      carvingPurity: 100,
      turnRadiusEst: 999,
    };
  }

  teleport(x: number, z: number, facingYaw?: number, initialSpeed = 6.5): void {
    const b = this.query.resort.bounds;
    const cx = clamp(x, b.minX + 20, b.maxX - 20);
    const cz = clamp(z, b.minZ + 20, b.maxZ - 20);
    const t = this.query.sampleTerrain(cx, cz);
    const yaw = facingYaw ?? Math.atan2(t.fallLineX, t.fallLineZ);

    this.state.x = cx;
    this.state.y = t.height;
    this.state.z = cz;
    this.state.vx = Math.sin(yaw) * initialSpeed;
    this.state.vy = 0;
    this.state.vz = Math.cos(yaw) * initialSpeed;
    this.state.speed = initialSpeed;
    this.state.speedKmh = initialSpeed * 3.6;
    this.state.skiYaw = yaw;
    this.state.velYaw = yaw;
    this.state.edgeAngle = 0;
    this.state.edgeAngleDeg = 0;
    this.state.slipAngleDeg = 0;
    this.state.absSlipDeg = 0;
    this.state.gForce = 1.0;
    this.state.kneeFlex = 0.25;
    this.state.stability = 100;
    this.state.isAirborne = false;
    this.state.polePlantTimer = 0;
    this.state.yawRate = 0;
    this.state.doublePolePhase = 0;
    this.state.isTucking = false;
    this.state.unweightPulse = 0;
    this.state.pelvisWorldY = t.height;
    this.state.mogulStanceProgress = t.surface === 'mogul' ? 1 : 0;
    this.state.crestPivotActive = false;
    this.state.collisionCooldown = 0;
    this.state.hitFlash = 0;
    this.state.surface = t.surface;
    this.state.slopeDeg = t.slopeDeg;
    this.state.elevM = t.height + b.elevOffset;
    this.state.trail = t.trail;
    this.state.mogulZone = t.mogulZone;
    this.state.treeZone = t.treeZone;
    this.startY = t.height;
    this.state.verticalM = 0;
    this.state.distanceM = 0;
    this.state.runTimeSec = 0;
    this.prevEdgeSign = 0;
    this.prevCrest = t.mogulCrestFactor;
    this.prevBaseSlopeY = this.query.sampleBaseHeight(cx, cz);
  }

  step(dtRaw: number, input: SkiInput): TerrainSample {
    const dt = clamp(dtRaw, 0.001, 0.04);
    const s = this.state;
    const cfg = TURN_SHAPE_CONFIG[input.turnShapeMode];
    const surf = this.query.sampleTerrain(s.x, s.z);

    s.runTimeSec += dt;
    s.hitFlash = Math.max(0, s.hitFlash - dt * 2.5);
    s.collisionCooldown = Math.max(0, s.collisionCooldown - dt);
    s.polePlantTimer = Math.max(0, s.polePlantTimer - dt);
    s.unweightPulse = Math.max(0, s.unweightPulse - dt * 3.6);

    // Horizontal speed & direction
    const vHoriz = Math.hypot(s.vx, s.vz);
    const isCarve = input.techniqueMode === 'carve';
    s.isBraking = input.brake;

    // 1. Edge angle & steering dynamics (sign: steer -1 = left -> positive yaw CCW, +1 = right -> negative yaw CW)
    const steer = clamp(input.steer, -1, 1);
    const maxEdgeRad = ((isCarve ? cfg.maxCarveEdgeDeg : cfg.maxSkidEdgeDeg) * Math.PI) / 180;
    const targetEdge = input.brake
      ? Math.sign(s.edgeAngle || 1) * (isCarve ? 0.85 : 0.72)
      : steer * maxEdgeRad;

    // Detect authentic mogul crest pivot state (balancing atop rounded dome with tips/tails free!)
    s.crestPivotActive = surf.surface === 'mogul' && !s.isAirborne && surf.mogulCrestFactor > 0.12;
    const targetStance = surf.surface === 'mogul' ? 1 : 0;
    s.mogulStanceProgress += (targetStance - s.mogulStanceProgress) * Math.min(1, dt * 6.5);

    const edgeRate =
      cfg.edgeRateRad *
      (s.crestPivotActive ? 1.4 : surf.surface === 'mogul' ? 1.15 : 1.0);
    s.edgeAngle = approach(s.edgeAngle, targetEdge, edgeRate * dt);
    s.edgeAngleDeg = (Math.abs(s.edgeAngle) * 180) / Math.PI;

    // Detect edge transition for pole plant (点杖) & unweighting extension (引伸换刃)
    const edgeSign = Math.abs(s.edgeAngle) > 0.14 ? Math.sign(s.edgeAngle) : 0;
    if (edgeSign !== 0 && edgeSign !== this.prevEdgeSign && s.speed > 3.5) {
      s.polePlantSide = edgeSign > 0 ? 1 : -1;
      s.polePlantTimer = 0.28;
      s.unweightPulse = 1.0;
      this.prevEdgeSign = edgeSign;
    }

    // 2. Gravity along slope tangent
    const g = 9.81;
    // Project (0, -g, 0) onto plane perpendicular to surface normal n
    const gDotN = -g * surf.normalY;
    let ax = -gDotN * surf.normalX;
    let az = -gDotN * surf.normalZ;

    // 3. Ski heading rotation: carve geometry vs skid pivot
    const effectiveSpeed = Math.max(vHoriz, 2.2);
    let targetYawRate = 0;

    if (!s.isAirborne) {
      if (isCarve) {
        // Pure sidecut carving: ω = v * sin(|θ|) / (R_sc * max(0.32, cos(θ)))
        const sinE = Math.sin(Math.abs(s.edgeAngle));
        const cosE = Math.max(0.34, Math.cos(s.edgeAngle));
        const carveGrip = surf.surface === 'groomed' ? 1.0 : surf.surface === 'tree' ? 0.78 : 0.68;
        const omega = (effectiveSpeed * sinE) / (cfg.sidecutRadiusM * cosE) * carveGrip;
        targetYawRate = -Math.sign(s.edgeAngle) * omega;
        if (input.brake) {
          // Turning uphill into a hockey-stop check
          targetYawRate = -Math.sign(s.edgeAngle || 1) * 2.4;
        }
      } else {
        // Skidding: active foot/hip pivot torque creates intentional slip angle (迎角)
        // On mogul crests, tips/tails are unweighted so skis pivot effortlessly (+48%)!
        // Inside troughs, trough walls slightly guide/stabilize skis.
        const terrainPivot =
          s.crestPivotActive
            ? 1.48
            : surf.surface === 'mogul'
              ? surf.mogulCrestFactor < -0.2 ? 0.92 : 1.18
              : surf.surface === 'tree'
                ? 1.12
                : 1.0;
        const pivotSpeedFactor = clamp(0.65 + vHoriz / 22, 0.65, 1.35);
        targetYawRate = -steer * cfg.skidYawRateRad * terrainPivot * pivotSpeedFactor;
        if (Math.abs(steer) < 0.05 && Math.abs(s.edgeAngle) > 0.08) {
          targetYawRate += -Math.sign(s.edgeAngle) * (vHoriz * 0.035);
        }
        if (input.brake) {
          // Hockey-stop / snowplow-skid sideways across fall line
          const fallYaw = Math.atan2(surf.fallLineX, surf.fallLineZ);
          const stopYaw = fallYaw + Math.sign(s.edgeAngle || 1) * (Math.PI * 0.44);
          const diff = wrapAngle(stopYaw - s.skiYaw);
          targetYawRate = clamp(diff * 4.5, -4.0, 4.0);
        }
      }
      s.skiYaw = wrapAngle(s.skiYaw + targetYawRate * dt);
    }
    s.yawRate = s.isAirborne ? 0 : targetYawRate;

    // 4. Ski local forward & lateral axes
    const fwdX = Math.sin(s.skiYaw);
    const fwdZ = Math.cos(s.skiYaw);
    const rightX = Math.cos(s.skiYaw);
    const rightZ = -Math.sin(s.skiYaw);

    let vFwd = s.vx * fwdX + s.vz * fwdZ;
    let vLat = s.vx * rightX + s.vz * rightZ;

    // 5. Compute lateral edge bite (carve = locked rail, skid = controlled snow shearing)
    if (!s.isAirborne) {
      let lateralGrip: number;
      if (isCarve) {
        // Strong carving edge lock on groomed corduroy, slightly softer in deep powder
        lateralGrip = surf.surface === 'groomed' ? 13.5 : surf.surface === 'tree' ? 7.8 : 6.2;
        if (Math.abs(s.edgeAngle) < 0.08) lateralGrip = 3.2;
      } else {
        // Intentional controlled slip angle (搓雪刷雪角 10°~34°)
        lateralGrip = surf.surface === 'groomed' ? 3.25 : surf.surface === 'tree' ? 2.75 : 3.5;
        if (input.brake) lateralGrip = 5.4;
      }

      // Compute acceleration projected in ski frame
      const aFwdGrav = ax * fwdX + az * fwdZ;
      const aLatGrav = ax * rightX + az * rightZ;
      vFwd += aFwdGrav * dt;
      vLat += aLatGrav * dt;

      // Apply forward thrust (pole push at low speed / tuck aero bonus)
      if (input.tuck) {
        if (vFwd < 9.0) {
          vFwd += 5.2 * dt; // double-pole skating push so flat links never stall
          s.doublePolePhase = (s.doublePolePhase + dt * 7.5) % (Math.PI * 2);
          s.isTucking = false;
        } else {
          vFwd += 1.6 * dt; // tucked acceleration
          s.doublePolePhase = 0;
          s.isTucking = true;
        }
      } else {
        s.doublePolePhase = 0;
        s.isTucking = false;
      }

      // Base snow kinetic friction & aerodynamic drag
      const muSnow =
        surf.surface === 'groomed'
          ? isCarve ? 0.018 : 0.032
          : surf.surface === 'tree'
            ? 0.072 // deep Wanlong powder drag
            : surf.surface === 'mogul'
              ? 0.045
              : 0.055;

      const aeroC = input.tuck ? 0.00058 : 0.00105;
      const dragDecel = muSnow * g * surf.normalY + aeroC * vFwd * Math.abs(vFwd);
      vFwd = Math.max(0, vFwd - dragDecel * dt);

      // Lateral snow shearing: in skid mode, shedding lateral velocity also scrubs forward speed proportionally!
      const slipRad = vHoriz > 1.2 ? Math.atan2(vLat, Math.max(0.5, vFwd)) : 0;
      const sinSlip2 = Math.sin(slipRad) * Math.sin(slipRad);

      if (isCarve) {
        // Pure carving redirects lateral momentum into forward momentum along the curved rail!
        const latAbsorb = vLat * (1 - Math.exp(-lateralGrip * dt));
        vLat -= latAbsorb;
        // Tiny induced carving friction (keeps rail carve noticeably faster than skidding)
        const carveLoss = 0.004 * Math.abs(s.edgeAngle) * vFwd * dt;
        vFwd = Math.max(0, vFwd - carveLoss);
      } else {
        // Skidding pushes snow sideways -> real controlled speed shedding on steep slopes!
        const latAbsorb = vLat * (1 - Math.exp(-lateralGrip * dt));
        vLat -= latAbsorb;
        const skidBrakeFactor = input.brake ? 14.0 : 5.4;
        const skidDecel = skidBrakeFactor * sinSlip2 * Math.max(0.4, vFwd * 0.14) + Math.abs(steer) * 1.15;
        vFwd = Math.max(0, vFwd - skidDecel * dt);
      }

      if (input.brake) {
        const stopDecel = isCarve ? 8.5 : 11.2;
        vFwd = Math.max(0, vFwd - stopDecel * dt);
        vLat *= Math.exp(-6.5 * dt);
      }

      // Gentle speed cap for realism (~105 km/h max)
      vFwd = Math.min(vFwd, 29.2);

      // Mogul 3D bump physics: impact-face speed check & trough wall banking guidance
      if (surf.surface === 'mogul') {
        const mogNow = this.query.sampleMogulOffset(s.x, s.z).heightOffset;
        const mogAhead = this.query.sampleMogulOffset(s.x + fwdX * 0.55, s.z + fwdZ * 0.55).heightOffset;
        const dMogAhead = mogAhead - mogNow;
        if (dMogAhead > 0.03) {
          if (!isCarve || input.absorb) {
            // Proper skid / absorbed impact-face check smoothly controls speed on Menglong/Dabentou!
            const checkDecel = (dMogAhead / 0.55) * (input.absorb ? 9.5 : 7.8) * Math.max(0.6, vFwd * 0.11);
            vFwd = Math.max(2.6, vFwd - checkDecel * dt);
          }
        }
        // Trough wall banking guides skis smoothly along serpentine U-shaped troughs
        if (surf.mogulCrestFactor < 0.2) {
          const mogL = this.query.sampleMogulOffset(s.x + rightX * 0.45, s.z + rightZ * 0.45).heightOffset;
          const mogR = this.query.sampleMogulOffset(s.x - rightX * 0.45, s.z - rightZ * 0.45).heightOffset;
          const troughBank = 2.8 * (mogR - mogL);
          vLat += troughBank * dt;
        }
      }

      // Keep slight natural drift if barely moving downhill on gentle trail
      s.vx = fwdX * vFwd + rightX * vLat;
      s.vz = fwdZ * vFwd + rightZ * vLat;

      // Update instantaneous yaw rate & G-force
      const curSpeed = Math.hypot(s.vx, s.vz);
      const centAcc = Math.abs(targetYawRate) * curSpeed;
      s.gForce = Math.hypot(1.0, centAcc / g);
      s.turnRadiusEst = Math.abs(targetYawRate) > 0.08 ? clamp(curSpeed / Math.abs(targetYawRate), 2, 120) : 120;

      // Keep subtle vertical velocity matching slope
      const newH = this.query.sampleHeightWithMoguls(s.x + s.vx * dt, s.z + s.vz * dt);
      s.vy = (newH - s.y) / dt;
    } else {
      // Airborne ballistic arc
      s.vy -= g * dt;
      s.vx *= Math.exp(-0.12 * dt);
      s.vz *= Math.exp(-0.12 * dt);
      s.gForce = 0.25;
    }

    // 6. Mogul knee absorption, quiet-upper-body pelvis suspension & lip-launch dynamics
    const targetFlex = input.absorb
      ? 0.94
      : input.tuck
        ? 0.72
        : surf.surface === 'mogul'
          ? clamp(0.36 + surf.mogulCrestFactor * 0.48, 0.06, 0.96)
          : clamp(0.24 + (Math.abs(s.edgeAngle) / 1.15) * 0.34, 0.18, 0.68);
    s.kneeFlex += (targetFlex - s.kneeFlex) * Math.min(1, dt * 13.0);

    if (surf.surface === 'mogul' && !s.isAirborne) {
      const crossedCrest = this.prevCrest < 0.25 && surf.mogulCrestFactor >= 0.25;
      if (crossedCrest && vHoriz > 5.0) {
        if (input.absorb || (!isCarve && input.turnShapeMode === 'short')) {
          // Good piston absorption keeps skis glued to snow and rewards stability
          s.stability = Math.min(100, s.stability + 4.5);
        } else if (isCarve && vHoriz > 10.5) {
          // Hard stiff carving over steep bump lips launches the skier upward!
          const launch = clamp((vHoriz - 8.5) * 0.31, 1.8, 4.8);
          s.vy = Math.max(s.vy, launch);
          s.isAirborne = true;
          s.stability = Math.max(15, s.stability - 14);
          s.hitFlash = 0.58;
        } else if (vHoriz > 14.2) {
          const launch = clamp((vHoriz - 12.8) * 0.22, 1.1, 3.0);
          s.vy = Math.max(s.vy, launch);
          s.isAirborne = true;
          s.stability = Math.max(25, s.stability - 5);
        }
      }
    } else if (!s.isAirborne) {
      s.stability = Math.min(100, s.stability + dt * 16);
    }
    this.prevCrest = surf.mogulCrestFactor;

    // Flatland hop with Space
    if (input.absorb && !s.isAirborne && surf.surface !== 'mogul' && vHoriz > 5.0 && s.kneeFlex > 0.8) {
      // Hold space subtly compresses knees; no involuntary pogo jumping
    }

    // 7. Integrate position
    const prevX = s.x;
    const prevZ = s.z;
    s.x += s.vx * dt;
    s.z += s.vz * dt;
    s.y += s.vy * dt;

    // Clamp to resort bounds with soft bounce
    const b = this.query.resort.bounds;
    const margin = 24;
    if (s.x < b.minX + margin) {
      s.x = b.minX + margin;
      s.vx = Math.abs(s.vx) * 0.4;
    } else if (s.x > b.maxX - margin) {
      s.x = b.maxX - margin;
      s.vx = -Math.abs(s.vx) * 0.4;
    }
    if (s.z < b.minZ + margin) {
      s.z = b.minZ + margin;
      s.vz = Math.abs(s.vz) * 0.4;
    } else if (s.z > b.maxZ - margin) {
      s.z = b.maxZ - margin;
      s.vz = -Math.abs(s.vz) * 0.4;
    }

    // 8. Tree trunk collision response (in tree-run zones)
    if (s.collisionCooldown <= 0) {
      const hitTree = this.query.findTreeCollision(s.x, s.z, 0.72);
      if (hitTree) {
        const nx = s.x - hitTree.x;
        const nz = s.z - hitTree.z;
        const d = Math.hypot(nx, nz) || 1;
        const unx = nx / d;
        const unz = nz / d;
        s.x = hitTree.x + unx * (hitTree.radius + 0.95);
        s.z = hitTree.z + unz * (hitTree.radius + 0.95);
        // Deflect and bleed speed realistically
        const dot = s.vx * unx + s.vz * unz;
        if (dot < 0) {
          s.vx -= 1.45 * dot * unx;
          s.vz -= 1.45 * dot * unz;
        }
        s.vx *= 0.48;
        s.vz *= 0.48;
        s.stability = Math.max(10, s.stability - 26);
        s.collisionCooldown = 0.45;
        s.hitFlash = 1.0;
      }
    }

    // 8b. Building / Lift-Station OBB collision (zero wall clipping!)
    const bHit = this.query.resolveBuildingCollision(s.x, s.z, 0.85);
    if (bHit.hit) {
      s.x = bHit.x;
      s.z = bHit.z;
      const vn = s.vx * bHit.nx + s.vz * bHit.nz;
      if (vn < 0) {
        // Slide smoothly along walls while shedding head-on impact speed
        s.vx -= vn * bHit.nx;
        s.vz -= vn * bHit.nz;
        if (vn < -4.5) {
          s.vx *= 0.65;
          s.vz *= 0.65;
          s.hitFlash = Math.max(s.hitFlash, 0.45);
          s.stability = Math.max(25, s.stability - 8);
        }
      }
    }

    // 9. Snap back to terrain height & update independent-suspension pelvisWorldY
    const newSurf = this.query.sampleTerrain(s.x, s.z);
    if (s.y <= newSurf.height + 0.04) {
      s.y = newSurf.height;
      s.isAirborne = false;
    }

    const baseSlopeY = this.query.sampleBaseHeight(s.x, s.z);
    if (newSurf.surface === 'mogul' && !s.isAirborne) {
      // Quiet upper body: track average slope elevation directly with minimal bump pass-through!
      // Holding Space absorbs 90% of bump height, skid+short absorbs 78%, passive absorbs 48%.
      const absorbRatio = input.absorb
        ? 0.90
        : !isCarve && input.turnShapeMode === 'short'
          ? 0.78
          : 0.48;
      // Add current vertical slope drop each step so pelvis glides parallel to the slope without lagging uphill!
      const slopeStep = baseSlopeY - this.prevBaseSlopeY;
      this.prevBaseSlopeY = baseSlopeY;
      s.pelvisWorldY += slopeStep;
      const targetPelvisBase = baseSlopeY + (1 - absorbRatio) * newSurf.mogulHeight + 0.14;
      s.pelvisWorldY += (targetPelvisBase - s.pelvisWorldY) * Math.min(1, dt * 10.0);
    } else {
      this.prevBaseSlopeY = baseSlopeY;
      s.pelvisWorldY += (s.y - s.pelvisWorldY) * Math.min(1, dt * 14.0);
    }

    // 10. Compute derived telemetry & biomechanics
    const stepDist = Math.hypot(s.x - prevX, s.z - prevZ);
    s.distanceM += stepDist;
    s.verticalM = Math.max(s.verticalM, this.startY - s.y);

    s.speed = Math.hypot(s.vx, s.vz);
    s.speedKmh = s.speed * 3.6;
    s.velYaw = s.speed > 0.4 ? Math.atan2(s.vx, s.vz) : s.skiYaw;
    const rawSlip = wrapAngle(s.velYaw - s.skiYaw);
    s.slipAngleDeg = s.speed > 0.9 ? (rawSlip * 180) / Math.PI : 0;
    s.absSlipDeg = Math.abs(s.slipAngleDeg);

    // Carving purity: 100 when slip <= 2.5°, smoothly drops to 0 as slip reaches 30°
    s.carvingPurity = Math.round(clamp(100 - ((s.absSlipDeg - 2.0) / 26.0) * 100, 0, 100));

    // Upper-body counter-rotation / separation (short turns lock torso toward fall line)
    const fallYaw = Math.atan2(newSurf.fallLineX, newSurf.fallLineZ);
    const diffFall = wrapAngle(fallYaw - s.skiYaw);
    const desiredSep = diffFall * cfg.upperBodySep;
    s.upperBodyYawOffset += (clamp(desiredSep, -0.85, 0.85) - s.upperBodyYawOffset) * Math.min(1, dt * 8);

    // Hip angulation: counter-lean outward during deep carving turns
    const targetAng = isCarve
      ? clamp((s.edgeAngle / 1.15) * 0.92, -1, 1)
      : clamp((s.edgeAngle / 0.8) * 0.48, -0.65, 0.65);
    s.angulation += (targetAng - s.angulation) * Math.min(1, dt * 9);

    // Pitch along ski heading using direct 2-point terrain sampling (including moguls!).
    // In right-handed coords, local +Z is ski tip. Rx(+pitch) rotates (0,0,1) -> (0, -sin(pitch), cos(pitch)).
    // So downhill (tipH < tailH) MUST yield positive pitch so tips hug the slope!
    const tipH = this.query.sampleHeightWithMoguls(s.x + fwdX * 0.80, s.z + fwdZ * 0.80);
    const tailH = this.query.sampleHeightWithMoguls(s.x - fwdX * 0.75, s.z - fwdZ * 0.75);
    const targetPitch = Math.atan2(tailH - tipH, 1.55);
    s.pitch = s.isAirborne
      ? approach(s.pitch, clamp(-s.vy * 0.045, -0.35, 0.45), dt * 2.2)
      : targetPitch;
    s.rollLeft = s.edgeAngle;
    s.rollRight = s.edgeAngle;

    s.surface = newSurf.surface;
    s.slopeDeg = newSurf.slopeDeg;
    s.elevM = newSurf.height + b.elevOffset;
    s.trail = newSurf.trail;
    s.mogulZone = newSurf.mogulZone;
    s.treeZone = newSurf.treeZone;

    return newSurf;
  }
}
