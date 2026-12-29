import * as THREE from 'three';
import type { LiftData, ResortData } from '../types/resort';
import { TerrainDataQuery } from '../physics/TerrainQuery';

interface CableSegment {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  len3d: number;
  cumStart: number;
}

interface LiftTrack {
  lift: LiftData;
  segs: CableSegment[];
  oneWayLen: number;
  cableHeight: number;
}

interface AnimatedCarrier {
  mesh: THREE.Group;
  track: LiftTrack;
  dist: number; // 0 .. 2 * oneWayLen (0..L going up, L..2L going down)
}

/**
 * Renders Wanlong's 9 lifts (1索~8索 + 卧龙魔毯) with:
 * - Exact unshifted OSM station coordinates (1索 & 2索 side-by-side 16.2m apart!)
 * - Exact real-world OSM pylon GPS coordinates (81 towers total)
 * - Compact 1:1 detachable open pass-through terminals with lift signage
 * - Continuous multi-segment haul ropes sheave-to-sheave
 * - True 1:1 physical carrier speeds (5.0–6.0 m/s, ~42–48m spacing)
 */
export class LiftSystem {
  readonly group = new THREE.Group();
  private readonly carriers: AnimatedCarrier[] = [];
  private readonly resort: ResortData;
  private readonly query: TerrainDataQuery;

  constructor(resort: ResortData, query: TerrainDataQuery) {
    this.resort = resort;
    this.query = query;

    for (const lift of resort.lifts) {
      this.buildLift(lift);
    }
  }

  private createStationSignTexture(text: string, sub: string, bg: string): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 6;
    ctx.strokeRect(6, 6, 500, 116);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = 'bold 46px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(text, 256, 62);
    ctx.font = '600 24px -apple-system, sans-serif';
    ctx.fillStyle = '#fef08a';
    ctx.fillText(sub, 256, 102);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private sampleTrack(track: LiftTrack, s: number, side: number): { x: number; y: number; z: number; yaw: number } {
    const clamped = Math.max(0, Math.min(track.oneWayLen, s));
    let seg = track.segs[track.segs.length - 1];
    for (let i = 0; i < track.segs.length; i++) {
      if (clamped <= track.segs[i].cumStart + track.segs[i].len3d) {
        seg = track.segs[i];
        break;
      }
    }
    const t = seg.len3d > 1e-4 ? (clamped - seg.cumStart) / seg.len3d : 0;
    const dx = seg.bx - seg.ax;
    const dz = seg.bz - seg.az;
    const flat = Math.hypot(dx, dz) || 1;
    const perpX = -dz / flat;
    const perpZ = dx / flat;
    return {
      x: seg.ax + dx * t + perpX * side,
      y: seg.ay + (seg.by - seg.ay) * t,
      z: seg.az + dz * t + perpZ * side,
      yaw: Math.atan2(dx, dz),
    };
  }

  private buildLift(lift: LiftData): void {
    const base = new THREE.Vector3(lift.base[0], this.query.sampleBaseHeight(lift.base[0], lift.base[2]), lift.base[2]);
    const top = new THREE.Vector3(lift.top[0], this.query.sampleBaseHeight(lift.top[0], lift.top[2]), lift.top[2]);

    if (lift.type === 'magic_carpet') {
      const len = base.distanceTo(top);
      const mid = base.clone().lerp(top, 0.5);
      const carpetGrp = new THREE.Group();
      carpetGrp.position.copy(mid).add(new THREE.Vector3(0, 0.22, 0));
      carpetGrp.lookAt(top.clone().add(new THREE.Vector3(0, 0.22, 0)));
      const belt = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.24, len),
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.78 })
      );
      const railMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.5, roughness: 0.4 });
      for (const sx of [-0.9, 0.9]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.85, len), railMat);
        rail.position.set(sx, 0.42, 0);
        carpetGrp.add(rail);
      }
      carpetGrp.add(belt);
      this.group.add(carpetGrp);
      return;
    }

    const cableHeight = lift.type === 'gondola' ? 11.2 : 8.6;
    const gauge = 2.15; // Half-gauge between uphill & downhill haul ropes (4.3m total)

    // Construct cable support waypoints from base -> exact OSM pylons -> top
    const waypoints: THREE.Vector3[] = [new THREE.Vector3(base.x, base.y + cableHeight, base.z)];
    for (const py of lift.pylons) {
      const gy = this.query.sampleBaseHeight(py[0], py[2]);
      waypoints.push(new THREE.Vector3(py[0], gy + cableHeight, py[2]));
    }
    waypoints.push(new THREE.Vector3(top.x, top.y + cableHeight, top.z));

    const segs: CableSegment[] = [];
    let cum = 0;
    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      const len3d = a.distanceTo(b);
      if (len3d < 0.5) continue;
      segs.push({ ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, len3d, cumStart: cum });
      cum += len3d;
    }
    const track: LiftTrack = { lift, segs, oneWayLen: cum, cableHeight };

    // Orientation at bottom & top terminals from first / last cable segment
    const baseSeg = segs[0];
    const topSeg = segs[segs.length - 1];
    const baseYaw = Math.atan2(baseSeg.bx - baseSeg.ax, baseSeg.bz - baseSeg.az);
    const topYaw = Math.atan2(topSeg.bx - topSeg.ax, topSeg.bz - topSeg.az);

    // Compact 1:1 detachable open pass-through terminals (w=8.2m -> 1索 & 2索 sit cleanly 16.2m apart!)
    const stRoofMat = new THREE.MeshStandardMaterial({
      color: lift.type === 'gondola' ? 0xb91c1c : 0x334155,
      roughness: 0.45,
      metalness: 0.25,
    });
    const stColMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.5, roughness: 0.42 });
    const stPlinthMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.88 });
    const snowCapMat = new THREE.MeshStandardMaterial({ color: 0xf4f8fc, roughness: 0.78 });

    const buildOpenStation = (pos: THREE.Vector3, yaw: number, isTop: boolean) => {
      const grp = new THREE.Group();
      grp.position.copy(pos);
      grp.rotation.y = yaw;

      const w = 8.2;
      const d = 15.5;
      const roofY = cableHeight + 1.45;

      // Deep slope-anchored concrete plinth reaching well below lowest station corner (zero overhang!)
      const cosY0 = Math.cos(yaw);
      const sinY0 = Math.sin(yaw);
      let minCornerH = pos.y;
      for (const lx of [-w * 0.55, 0, w * 0.55]) {
        for (const lz of [-d * 0.55, 0, d * 0.55]) {
          const wx = pos.x + lx * cosY0 + lz * sinY0;
          const wz = pos.z - lx * sinY0 + lz * cosY0;
          const ch = this.query.sampleBaseHeight(wx, wz);
          if (ch < minCornerH) minCornerH = ch;
        }
      }
      const plinthTop = 0.08;
      const plinthDepth = Math.max(8.0, (pos.y + plinthTop) - (minCornerH - 6.0));
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 0.8, plinthDepth, d + 0.8), stPlinthMat);
      plinth.position.y = plinthTop - plinthDepth * 0.5;
      plinth.receiveShadow = true;
      grp.add(plinth);

      for (const sx of [-w * 0.44, w * 0.44]) {
        for (const sz of [-d * 0.36, d * 0.36]) {
          const col = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, roofY, 8), stColMat);
          col.position.set(sx, roofY * 0.5, sz);
          col.castShadow = true;
          grp.add(col);
        }
      }

      const canopy = new THREE.Mesh(new THREE.BoxGeometry(w + 1.0, 1.25, d + 1.2), stRoofMat);
      canopy.position.y = roofY + 0.6;
      canopy.castShadow = true;
      const snowTop = new THREE.Mesh(new THREE.BoxGeometry(w + 0.8, 0.32, d + 0.8), snowCapMat);
      snowTop.position.y = roofY + 1.38;
      const beam = new THREE.Mesh(new THREE.BoxGeometry(w - 1.2, 0.82, 2.0), stColMat);
      beam.position.set(0, cableHeight + 0.6, isTop ? d * 0.2 : -d * 0.2);
      grp.add(canopy, snowTop, beam);

      if (!isTop) {
        const sTex = this.createStationSignTexture(
          lift.name,
          `${lift.lengthM}m · ${lift.speedMps.toFixed(1)}m/s · 落差${Math.round(lift.dropM)}m`,
          lift.type === 'gondola' ? '#991b1b' : '#1e293b'
        );
        const sBoard = new THREE.Mesh(
          new THREE.BoxGeometry(6.8, 1.65, 0.22),
          new THREE.MeshStandardMaterial({ map: sTex, roughness: 0.4 })
        );
        sBoard.position.set(0, roofY + 0.5, -d * 0.5 - 0.72);
        sBoard.rotation.y = Math.PI;
        grp.add(sBoard);
      }

      this.group.add(grp);

      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      for (const sx of [-w * 0.44, w * 0.44]) {
        const wx = pos.x + sx * cosY;
        const wz = pos.z - sx * sinY;
        this.query.registerBuildingCollider(
          `${lift.id}-${isTop ? 'top' : 'base'}-${sx > 0 ? 'l' : 'r'}`,
          wx,
          wz,
          0.9,
          d * 0.4,
          yaw,
          pos.y,
          pos.y + roofY
        );
      }
    };

    buildOpenStation(base, baseYaw, false);
    buildOpenStation(top, topYaw, true);

    // Exact real-world OSM pylon towers & multi-segment haul ropes
    const pylonMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.58, roughness: 0.42 });
    const sheaveMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.35 });
    const cablePtsL: THREE.Vector3[] = [];
    const cablePtsR: THREE.Vector3[] = [];

    for (let i = 0; i < waypoints.length; i++) {
      const wp = waypoints[i];
      const segRef = segs[Math.min(segs.length - 1, Math.max(0, i === waypoints.length - 1 ? segs.length - 1 : i))];
      const dx = segRef.bx - segRef.ax;
      const dz = segRef.bz - segRef.az;
      const flat = Math.hypot(dx, dz) || 1;
      const perpX = -dz / flat;
      const perpZ = dx / flat;

      cablePtsL.push(new THREE.Vector3(wp.x - perpX * gauge, wp.y, wp.z - perpZ * gauge));
      cablePtsR.push(new THREE.Vector3(wp.x + perpX * gauge, wp.y, wp.z + perpZ * gauge));

      if (i > 0 && i < waypoints.length - 1) {
        const gy = wp.y - cableHeight;
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.52, cableHeight + 1.2, 7), pylonMat);
        pole.position.set(wp.x, gy + cableHeight * 0.5 - 0.6, wp.z);
        pole.castShadow = true;
        const cross = new THREE.Mesh(new THREE.BoxGeometry(gauge * 2 + 1.2, 0.42, 0.48), pylonMat);
        cross.position.set(wp.x, wp.y + 0.05, wp.z);
        cross.rotation.y = Math.atan2(dx, dz);
        const sheaveL = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.52, 2.2), sheaveMat);
        sheaveL.position.set(wp.x - perpX * gauge, wp.y - 0.08, wp.z - perpZ * gauge);
        sheaveL.rotation.y = Math.atan2(dx, dz);
        const sheaveR = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.52, 2.2), sheaveMat);
        sheaveR.position.set(wp.x + perpX * gauge, wp.y - 0.08, wp.z + perpZ * gauge);
        sheaveR.rotation.y = Math.atan2(dx, dz);
        this.group.add(pole, cross, sheaveL, sheaveR);
      }
    }

    const cableMat = new THREE.LineBasicMaterial({ color: 0x1e293b });
    this.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(cablePtsL), cableMat));
    this.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(cablePtsR), cableMat));

    // Moving Wanlong 1:1 carriers (red 8-person gondolas / bubble high-speed chairs)
    const loopLen = cum * 2;
    const spacingM = lift.type === 'gondola' ? 68 : 54;
    const carrierCount = Math.max(12, Math.round(loopLen / spacingM));
    const gondolaMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.32, metalness: 0.22 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.12, metalness: 0.85 });
    const bubbleMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
      roughness: 0.08,
      metalness: 0.65,
    });
    const chairMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55 });
    const hangerMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.62 });

    for (let i = 0; i < carrierCount; i++) {
      const grp = new THREE.Group();
      if (lift.type === 'gondola') {
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.0, 5), hangerMat);
        arm.position.y = -1.0;
        const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.3, 2.0), gondolaMat);
        cabin.position.y = -2.85;
        const band = new THREE.Mesh(new THREE.BoxGeometry(2.28, 0.96, 2.08), glassMat);
        band.position.y = -2.42;
        grp.add(arm, cabin, band);
      } else {
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.9, 5), hangerMat);
        arm.position.y = -0.95;
        const seatW = lift.occupancy >= 6 ? 2.9 : 2.1;
        const seat = new THREE.Mesh(new THREE.BoxGeometry(seatW, 0.24, 0.72), chairMat);
        seat.position.y = -1.95;
        const back = new THREE.Mesh(new THREE.BoxGeometry(seatW, 0.82, 0.18), chairMat);
        back.position.set(0, -1.62, -0.32);
        grp.add(arm, seat, back);
        if (lift.id === 'lift-2' || lift.id === 'lift-6') {
          const hood = new THREE.Mesh(new THREE.BoxGeometry(seatW + 0.06, 0.92, 0.86), bubbleMat);
          hood.position.set(0, -1.55, 0.06);
          grp.add(hood);
        }
      }
      this.group.add(grp);
      this.carriers.push({
        mesh: grp,
        track,
        dist: (i / carrierCount) * loopLen,
      });
    }
  }

  update(dt: number): void {
    for (const c of this.carriers) {
      const loopLen = c.track.oneWayLen * 2;
      if (loopLen < 1) continue;
      // True 1:1 physical haul-rope speed (5.0–6.0 m/s)!
      c.dist = (c.dist + c.track.lift.speedMps * dt) % loopLen;
      const up = c.dist < c.track.oneWayLen;
      const s = up ? c.dist : loopLen - c.dist;
      const side = up ? -2.15 : 2.15;
      const pt = this.sampleTrack(c.track, s, side);
      c.mesh.position.set(pt.x, pt.y, pt.z);
      c.mesh.rotation.y = pt.yaw + (up ? 0 : Math.PI);
    }
  }

  findNearbyBaseStation(x: number, z: number, maxDist = 28): LiftData | null {
    let best: LiftData | null = null;
    let bestD = maxDist;
    for (const l of this.resort.lifts) {
      const d = Math.hypot(x - l.base[0], z - l.base[2]);
      if (d < bestD) {
        bestD = d;
        best = l;
      }
    }
    return best;
  }
}
