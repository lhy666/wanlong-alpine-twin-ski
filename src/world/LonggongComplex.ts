import * as THREE from 'three';
import type { BuildingFootprintData, ResortData } from '../types/resort';
import { TerrainDataQuery } from '../physics/TerrainQuery';

/**
 * True 1:1 Wanlong Ski Resort architecture builder.
 * Extrudes ALL 16 real buildings directly from their exact OpenStreetMap GPS polygon footprints:
 * - way 1153883032: 聚龙殿 · 龙宫酒店 一体化综合体 (North road podium + South Snow Beach ski-in/ski-out
 *   3F timber terrace + lower 聚龙殿 ski hall/food court + stepped upper 龙宫酒店 guestroom wing).
 *   NO fictional European church clock spire!
 * - way 1153883045: 雪板寄存 · 租赁中心 right next to 2索下站
 * - way 259557731:  万龙双龙酒店 (exact 18-vertex multi-wing polygon)
 * - way 1032077621: 盛龙公寓 (exact 12-vertex L-wing polygon)
 * - way 259554545:  红花梁 2110.3m 山顶餐厅 & way 1153883030 万龙阅读空间
 * - Plus a 1:1 Honghualiang 2110.3m Summit Elevation Monument near summitSpawn.
 *
 * Coordinate mapping for ExtrudeGeometry (PITFALL-FREE):
 *   Shape points use (sx, sy) = (wx - cx, -(wz - cz)).
 *   Extrude along +Z by H, then rotateX(-Math.PI/2): (sx, sy, u) -> (lx, +u, +lz)!
 * Every building samples its full footprint vertices/interior for minH & maxH, extrudes a deep
 * granite plinth down to minH - 8.0m (zero floating corners!), and registers an exact 2D polygon collider.
 */
export class LonggongComplex {
  readonly group = new THREE.Group();
  private readonly resort: ResortData;
  private readonly query: TerrainDataQuery;

  private readonly stoneMat: THREE.MeshStandardMaterial;
  private readonly stuccoMat: THREE.MeshStandardMaterial;
  private readonly darkWoodMat: THREE.MeshStandardMaterial;
  private readonly warmWoodMat: THREE.MeshStandardMaterial;
  private readonly roofRedMat: THREE.MeshStandardMaterial;
  private readonly roofSlateMat: THREE.MeshStandardMaterial;
  private readonly snowRoofMat: THREE.MeshStandardMaterial;
  private readonly steelMat: THREE.MeshStandardMaterial;
  private readonly warmGlassMat: THREE.MeshStandardMaterial;
  private readonly deckMat: THREE.MeshStandardMaterial;

  constructor(resort: ResortData, query: TerrainDataQuery) {
    this.resort = resort;
    this.query = query;

    this.stoneMat = new THREE.MeshStandardMaterial({
      map: this.createStoneTexture(),
      roughness: 0.9,
      metalness: 0.04,
    });
    this.stuccoMat = new THREE.MeshStandardMaterial({ color: 0xede5d7, roughness: 0.84 });
    this.darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x4b2f1d, roughness: 0.82 });
    this.warmWoodMat = new THREE.MeshStandardMaterial({ color: 0x8b5632, roughness: 0.78 });
    this.roofRedMat = new THREE.MeshStandardMaterial({ color: 0x88231e, roughness: 0.62 });
    this.roofSlateMat = new THREE.MeshStandardMaterial({ color: 0x2e3b49, roughness: 0.58 });
    this.snowRoofMat = new THREE.MeshStandardMaterial({ color: 0xf4f8fc, roughness: 0.76 });
    this.steelMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.55, roughness: 0.4 });
    this.warmGlassMat = new THREE.MeshStandardMaterial({
      color: 0xfde68a,
      emissive: 0xd97706,
      emissiveIntensity: 0.4,
      roughness: 0.14,
      metalness: 0.42,
    });
    this.deckMat = new THREE.MeshStandardMaterial({ color: 0x7c4e2e, roughness: 0.88 });

    this.buildAll();
    this.buildSummitMonument();
  }

  private createStoneTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#5c6066';
    ctx.fillRect(0, 0, 256, 128);
    for (let row = 0; row < 6; row++) {
      const y = row * 22;
      let x = (row % 2) * -18;
      while (x < 256) {
        const w = 28 + ((x * 13 + row * 7) & 15);
        const shade = 88 + ((x * 7 + row * 19) % 34);
        ctx.fillStyle = `rgb(${shade + 6},${shade + 4},${shade})`;
        ctx.fillRect(x + 2, y + 2, w - 3, 18);
        x += w;
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1 / 12, 1 / 6);
    return tex;
  }

  private createWindowGridTexture(cols: number, rows: number, nightGlow = true, baseHex = '#ede5d7'): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, 512, 256);
    const cw = 512 / cols;
    const rh = 256 / rows;
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const x = col * cw + cw * 0.16;
        const y = r * rh + rh * 0.18;
        const w = cw * 0.68;
        const h = rh * 0.62;
        ctx.fillStyle = '#472c1b';
        ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
        const lit = nightGlow && ((col * 7 + r * 11) % 3 !== 0);
        const grad = ctx.createLinearGradient(x, y, x, y + h);
        if (lit) {
          grad.addColorStop(0, '#fcd34d');
          grad.addColorStop(0.55, '#fbbf24');
          grad.addColorStop(1, '#d97706');
        } else {
          grad.addColorStop(0, '#476887');
          grad.addColorStop(1, '#263a4f');
        }
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#334155';
        ctx.fillRect(x + w * 0.5 - 1.5, y, 3, h);
        ctx.fillRect(x, y + h * 0.52, w, 2.5);
      }
      ctx.fillStyle = '#5c3823';
      ctx.fillRect(0, r * rh, 512, 5);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    // ExtrudeGeometry side UVs are in world meters: 1 repeat = 18m horizontal (5 bays @ 3.6m) x 7m vertical (2 floors @ 3.5m)
    tex.repeat.set(1 / 18, 1 / 7);
    return tex;
  }

  private createSignTexture(title: string, subtitle: string, bg: string, border = '#f59e0b'): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 176;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 640, 176);
    ctx.strokeStyle = border;
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, 624, 160);
    ctx.fillStyle = '#fef3c7';
    ctx.textAlign = 'center';
    ctx.font = 'bold 54px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(title, 320, 84);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 26px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(subtitle, 320, 138);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private makeLocalShape(poly: [number, number][], cx: number, cz: number): THREE.Shape {
    const shape = new THREE.Shape();
    for (let i = 0; i < poly.length; i++) {
      const sx = poly[i][0] - cx;
      const sy = -(poly[i][1] - cz);
      if (i === 0) shape.moveTo(sx, sy);
      else shape.lineTo(sx, sy);
    }
    shape.closePath();
    return shape;
  }

  private makeExtrudedMesh(
    shape: THREE.Shape,
    height: number,
    sideMat: THREE.Material,
    capMat: THREE.Material,
    castShadow = true
  ): THREE.Mesh {
    const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, [capMat, sideMat]);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    return mesh;
  }

  private samplePolyHeights(poly: [number, number][], cx: number, cz: number): { minH: number; maxH: number } {
    let minH = Infinity;
    let maxH = -Infinity;
    const sample = (x: number, z: number) => {
      const h = this.query.sampleBaseHeight(x, z);
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    };
    sample(cx, cz);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      sample(a[0], a[1]);
      sample(0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]));
      sample(0.5 * (a[0] + cx), 0.5 * (a[1] + cz));
    }
    return { minH, maxH };
  }

  private buildOrientedPitchedRoof(w: number, d: number, ridgeH: number, mat: THREE.Material, addSnow = true): THREE.Group {
    const g = new THREE.Group();
    const hw = w * 0.5 + 1.0;
    const hd = d * 0.5 + 1.0;
    const slopeLen = Math.hypot(hd, ridgeH);
    const angle = Math.atan2(ridgeH, hd);
    const thick = 0.48;

    for (const side of [-1, 1]) {
      const plane = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, thick, slopeLen + 0.5), mat);
      plane.position.set(0, ridgeH * 0.5, side * hd * 0.5);
      plane.rotation.x = side * angle;
      plane.castShadow = true;
      plane.receiveShadow = true;
      g.add(plane);

      if (addSnow) {
        const snow = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 - 0.3, 0.34, slopeLen), this.snowRoofMat);
        snow.position.set(0, ridgeH * 0.5 + thick * 0.5 + 0.14, side * hd * 0.5);
        snow.rotation.x = side * angle;
        snow.receiveShadow = true;
        g.add(snow);
      }
    }

    const triShape = new THREE.Shape();
    triShape.moveTo(-hd + 1.0, 0);
    triShape.lineTo(hd - 1.0, 0);
    triShape.lineTo(0, ridgeH);
    triShape.closePath();
    const triGeo = new THREE.ShapeGeometry(triShape);
    for (const side of [-1, 1]) {
      const endWall = new THREE.Mesh(triGeo, this.stuccoMat);
      endWall.position.set(side * (w * 0.5 - 0.05), 0, 0);
      endWall.rotation.y = side === 1 ? Math.PI / 2 : -Math.PI / 2;
      g.add(endWall);
    }

    const ridgeCap = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, 0.4, 0.8), this.snowRoofMat);
    ridgeCap.position.set(0, ridgeH + 0.22, 0);
    g.add(ridgeCap);
    return g;
  }

  private getOrientedBounds(poly: [number, number][], cx: number, cz: number, yaw: number): {
    minU: number; maxU: number; minV: number; maxV: number;
  } {
    // Axis U along building principal edge (sin yaw, cos yaw); axis V perpendicular right (-cos yaw, sin yaw)
    const ux = Math.sin(yaw);
    const uz = Math.cos(yaw);
    const vx = -uz;
    const vz = ux;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const [wx, wz] of poly) {
      const dx = wx - cx;
      const dz = wz - cz;
      const u = dx * ux + dz * uz;
      const v = dx * vx + dz * vz;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    return { minU, maxU, minV, maxV };
  }

  private buildSkiRack(lengthM = 5.2): THREE.Group {
    const rack = new THREE.Group();
    const bar = new THREE.Mesh(new THREE.BoxGeometry(lengthM, 0.08, 0.12), this.steelMat);
    bar.position.y = 1.05;
    rack.add(bar);
    for (const sx of [-lengthM * 0.46, lengthM * 0.46]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.1, 0.1), this.steelMat);
      leg.position.set(sx, 0.55, 0);
      rack.add(leg);
    }
    const colors = [0xef4444, 0x0284c7, 0xf59e0b, 0x10b981, 0xf97316];
    const step = 0.55;
    let idx = 0;
    for (let k = -lengthM * 0.4; k <= lengthM * 0.4; k += step) {
      const mat = new THREE.MeshStandardMaterial({ color: colors[idx % colors.length], roughness: 0.35 });
      const skiPair = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.56, 0.05), mat);
      skiPair.position.set(k, 0.78, 0.18);
      skiPair.rotation.x = -0.18;
      rack.add(skiPair);
      idx++;
    }
    return rack;
  }

  private buildAll(): void {
    for (const b of this.resort.buildings) {
      if (b.archetype === 'julongdian_complex') {
        this.buildJulongdianIntegrated(b);
      } else {
        this.buildExtrudedBuilding(b);
      }
    }
  }

  /**
   * True 1:1 聚龙殿 + 龙宫酒店 Integrated Complex on exact OSM way 1153883032 (131m x 73m).
   * Split-level design matching real Wanlong:
   *  - Lower 1F–2F granite road podium visible on the lower North (-Z) valley side
   *  - South (+Z) Snow Beach ski-in/ski-out timber terrace apron flush with the slope facing 1索/2索
   *  - 3F–4F 聚龙殿 ski hall & food court (full polygon footprint)
   *  - Stepped 5F–8F 万龙龙宫酒店 guestrooms rising directly above the North side of the ski hall
   */
  private buildJulongdianIntegrated(b: BuildingFootprintData): void {
    const [cx, , cz] = b.center;
    const { minH, maxH } = this.samplePolyHeights(b.footprint, cx, cz);
    const plazaFloorY = b.plazaFloorY ?? maxH + 0.16;
    const shape = this.makeLocalShape(b.footprint, cx, cz);

    const grp = new THREE.Group();
    grp.position.set(cx, 0, cz);
    this.group.add(grp);

    // 1. Deep granite road podium reaching down safely into the North access valley
    const baseBottom = minH - 8.0;
    const podiumH = plazaFloorY - baseBottom;
    const podium = this.makeExtrudedMesh(shape, podiumH, this.stoneMat, this.stoneMat, false);
    podium.position.y = baseBottom;
    grp.add(podium);

    // 2. Full-footprint 聚龙殿 Ski Hall & Food Court (plazaFloorY .. +9.2m)
    const hallH = 9.2;
    const hallWinTex = this.createWindowGridTexture(5, 2, true, '#efe8db');
    const hallWallMat = new THREE.MeshStandardMaterial({ map: hallWinTex, roughness: 0.42 });
    const hallMesh = this.makeExtrudedMesh(shape, hallH, hallWallMat, this.snowRoofMat, true);
    hallMesh.position.y = plazaFloorY;
    grp.add(hallMesh);

    // Dark timber cornice rim crowning the 聚龙殿 ski-hall roof terrace
    const cornice = this.makeExtrudedMesh(shape, 0.55, this.darkWoodMat, this.snowRoofMat, false);
    cornice.position.y = plazaFloorY + hallH - 0.1;
    grp.add(cornice);

    // 3. Stepped Upper 5F–8F 万龙龙宫酒店 Guestroom Wing above the North/rear portion (set back from South ski terrace!)
    const ob = this.getOrientedBounds(b.footprint, cx, cz, b.yaw);
    const longLen = ob.maxU - ob.minU;
    const shortW = ob.maxV - ob.minV;
    // Determine which local V direction points North (-Z)
    const vz = Math.sin(b.yaw);
    const northSign = vz < 0 ? 1 : -1;

    const hotelW = Math.max(24, longLen * 0.88);
    const hotelD = Math.max(20, shortW * 0.62);
    const hotelH = 13.8;
    const uMid = 0.5 * (ob.minU + ob.maxU);
    // Shift upper hotel toward the North edge so the South (+Z) edge keeps a dramatic ski-hall skylight terrace
    const vCenter = northSign > 0 ? ob.maxV - hotelD * 0.5 - 2.0 : ob.minV + hotelD * 0.5 + 2.0;

    // Place directly in world-aligned group using makeBasis(axisU, Up, axisV)
    const hotelRoot = new THREE.Group();
    const mBasis = new THREE.Matrix4();
    const axisU = new THREE.Vector3(Math.sin(b.yaw), 0, Math.cos(b.yaw));
    const axisUp = new THREE.Vector3(0, 1, 0);
    // Right-handed basis: X = axisU, Y = Up, Z = axisU x Up = (-cos yaw, 0, sin yaw) = V
    const axisV = new THREE.Vector3(-Math.cos(b.yaw), 0, Math.sin(b.yaw));
    mBasis.makeBasis(axisU, axisUp, axisV);
    hotelRoot.quaternion.setFromRotationMatrix(mBasis);
    hotelRoot.position.set(
      axisU.x * uMid + axisV.x * vCenter,
      plazaFloorY + hallH,
      axisU.z * uMid + axisV.z * vCenter
    );
    grp.add(hotelRoot);

    const hotelWinTex = this.createWindowGridTexture(6, 2, true, '#eee5d5');
    hotelWinTex.repeat.set(1, 2);
    const hotelMat = new THREE.MeshStandardMaterial({ map: hotelWinTex, roughness: 0.44 });
    const hotelBox = new THREE.Mesh(
      new THREE.BoxGeometry(hotelW, hotelH, hotelD),
      [hotelMat, hotelMat, this.stuccoMat, this.stuccoMat, hotelMat, hotelMat]
    );
    hotelBox.position.y = hotelH * 0.5;
    hotelBox.castShadow = true;
    hotelBox.receiveShadow = true;
    hotelRoot.add(hotelBox);

    // Timber guestroom balconies along both long facades
    for (const fy of [3.5, 7.0, 10.5]) {
      for (const side of [-1, 1]) {
        const balc = new THREE.Mesh(new THREE.BoxGeometry(hotelW - 6, 0.32, 1.8), this.darkWoodMat);
        balc.position.set(0, fy, side * (hotelD * 0.5 + 0.5));
        const rail = new THREE.Mesh(new THREE.BoxGeometry(hotelW - 6, 0.85, 0.16), this.warmWoodMat);
        rail.position.set(0, fy + 0.52, side * (hotelD * 0.5 + 1.32));
        hotelRoot.add(balc, rail);
      }
    }

    // Snow-capped dark-red alpine pitched roof (NO fictional European church spire!)
    const mainRoof = this.buildOrientedPitchedRoof(hotelW, hotelD, b.roofHeightM, this.roofRedMat, true);
    mainRoof.position.y = hotelH;
    hotelRoot.add(mainRoof);

    // Prominent South (+Z) facade signage on the upper hotel wall facing 1索/2索 & slopes
    const southZSign = -northSign;
    const hotelSignTex = this.createSignTexture('万龙龙宫酒店', 'DRAGON PALACE HOTEL · SKI IN / OUT', '#1e293b', '#f59e0b');
    const hotelSign = new THREE.Mesh(
      new THREE.BoxGeometry(28, 3.6, 0.45),
      new THREE.MeshStandardMaterial({ map: hotelSignTex, roughness: 0.35 })
    );
    hotelSign.position.set(0, hotelH - 1.4, southZSign * (hotelD * 0.5 + 1.2));
    hotelRoot.add(hotelSign);

    // 4. South (+Z) Slope-Facing Ski-In/Ski-Out Timber Terrace Apron, Arcade Portals, Flags & Ski Racks
    const hallSignTex = this.createSignTexture(b.name, b.subtitle ?? '雪具大厅 · 滑进滑出', '#7f1d1d', '#f59e0b');
    const flagMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, side: THREE.DoubleSide, roughness: 0.6 });
    let placedMainSign = false;

    for (let i = 0; i < b.footprint.length; i++) {
      const a = b.footprint[i];
      const next = b.footprint[(i + 1) % b.footprint.length];
      const ex = next[0] - a[0];
      const ez = next[1] - a[1];
      const len = Math.hypot(ex, ez);
      if (len < 16) continue;
      // Outward normal of CCW polygon in (x, -z) transformed back to world (x, z)
      // Check midpoint slightly shifted along perpendicular candidates to guarantee outward (+Z facing)
      let nx = -ez / len;
      let nz = ex / len;
      const mx = 0.5 * (a[0] + next[0]);
      const mz = 0.5 * (a[1] + next[1]);
      if ((mx + nx - cx) * (mx - cx) + (mz + nz - cz) * (mz - cz) < (mx - cx) ** 2 + (mz - cz) ** 2) {
        nx = -nx;
        nz = -nz;
      }
      if (nz < 0.55) continue; // Only South slope-facing frontage!

      const deckD = 8.5;
      // Sample actual snow height across this terrace frontage so snow NEVER clips through the deck!
      const ux = ex / len;
      const uz = ez / len;
      let edgeMaxH = plazaFloorY;
      for (const f of [-0.45, -0.2, 0, 0.2, 0.45]) {
        for (const dOff of [0.5, deckD * 0.5, deckD]) {
          const sx = mx + ux * (len * f) + nx * dOff;
          const sz = mz + uz * (len * f) + nz * dOff;
          const sh = this.query.sampleBaseHeight(sx, sz);
          if (sh > edgeMaxH) edgeMaxH = sh;
        }
      }
      const deckSurfaceY = Math.max(plazaFloorY, edgeMaxH + 0.14);
      const localDeckLift = deckSurfaceY - plazaFloorY;

      const edgeGrp = new THREE.Group();
      const edgeYaw = Math.atan2(nx, nz);
      edgeGrp.position.set(mx, plazaFloorY, mz);
      edgeGrp.rotation.y = edgeYaw;
      this.group.add(edgeGrp);

      // Grounded stone apron under timber deck extending deeply into slope below
      const deckBase = new THREE.Mesh(new THREE.BoxGeometry(len, 10.0 + localDeckLift, deckD), this.stoneMat);
      deckBase.position.set(0, localDeckLift - (10.0 + localDeckLift) * 0.5, deckD * 0.5);
      deckBase.receiveShadow = true;
      const deckTop = new THREE.Mesh(new THREE.BoxGeometry(len + 0.4, 0.28, deckD + 0.3), this.deckMat);
      deckTop.position.set(0, localDeckLift + 0.08, deckD * 0.5);
      deckTop.receiveShadow = true;
      edgeGrp.add(deckBase, deckTop);

      // Timber canopy above glowing ski-hall entrances
      const canopy = new THREE.Mesh(new THREE.BoxGeometry(len, 0.48, 3.8), this.darkWoodMat);
      canopy.position.set(0, 4.9, 1.9);
      const canopySnow = new THREE.Mesh(new THREE.BoxGeometry(len, 0.22, 3.5), this.snowRoofMat);
      canopySnow.position.set(0, 5.24, 1.9);
      edgeGrp.add(canopy, canopySnow);

      // Granite arcade columns & glowing entrance portals
      const colStep = 9.0;
      for (let ox = -len * 0.42; ox <= len * 0.42; ox += colStep) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(0.95, 4.8, 0.95), this.stoneMat);
        col.position.set(ox, 2.4, 0.45);
        col.castShadow = true;
        edgeGrp.add(col);
      }
      for (const dx of [-len * 0.28, 0, len * 0.28]) {
        const doorFrame = new THREE.Mesh(new THREE.BoxGeometry(5.8, 3.5, 0.3), this.darkWoodMat);
        doorFrame.position.set(dx, 1.85, 0.16);
        const doorGlow = new THREE.Mesh(new THREE.PlaneGeometry(5.0, 3.0), this.warmGlassMat);
        doorGlow.position.set(dx, 1.8, 0.33);
        edgeGrp.add(doorFrame, doorGlow);
      }

      // Outdoor twin-ski racks on the raised timber terrace
      for (const rx of [-len * 0.34, -len * 0.14, len * 0.14, len * 0.34]) {
        const rack = this.buildSkiRack(4.8);
        rack.position.set(rx, localDeckLift + 0.22, 6.2);
        edgeGrp.add(rack);
      }

      // Register OBB collider over the raised terrace deck so skier stops cleanly at snow edge (no sinking in corners!)
      const deckCx = mx + nx * (deckD * 0.5);
      const deckCz = mz + nz * (deckD * 0.5);
      this.query.registerBuildingCollider(
        `${b.id}-terrace-${i}`,
        deckCx,
        deckCz,
        len * 0.5 + 0.2,
        deckD * 0.5 + 0.2,
        edgeYaw,
        plazaFloorY - 4.0,
        deckSurfaceY + 5.5
      );

      // Main 聚龙殿 signboard on longest South frontage — flags positioned FAR outside signboard width!
      if (!placedMainSign && len > 45) {
        placedMainSign = true;
        const signBoard = new THREE.Mesh(
          new THREE.BoxGeometry(26, 3.6, 0.45),
          new THREE.MeshStandardMaterial({ map: hallSignTex, roughness: 0.35 })
        );
        signBoard.position.set(0, 7.1, 0.75);
        edgeGrp.add(signBoard);

        const flagOffset = Math.max(22, len * 0.43);
        for (const fx of [-flagOffset, flagOffset]) {
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 5.6, 7), this.steelMat);
          pole.position.set(fx, localDeckLift + 2.8, deckD - 0.9);
          const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 3.0), flagMat);
          flag.position.set(fx + 0.7, localDeckLift + 4.1, deckD - 0.9);
          edgeGrp.add(pole, flag);
        }
      }
    }

    // Register exact polygon collider
    this.query.registerPolygonCollider(
      b.id,
      b.footprint,
      baseBottom,
      plazaFloorY + hallH + hotelH + b.roofHeightM
    );
  }

  private buildExtrudedBuilding(b: BuildingFootprintData): void {
    const [cx, , cz] = b.center;
    const { minH, maxH } = this.samplePolyHeights(b.footprint, cx, cz);
    const floorY = maxH + 0.18;
    const baseBottom = minH - 8.0;
    const shape = this.makeLocalShape(b.footprint, cx, cz);

    const grp = new THREE.Group();
    grp.position.set(cx, 0, cz);
    this.group.add(grp);

    // 1. Grounded granite plinth foundation reaching safely into slope
    const plinth = this.makeExtrudedMesh(shape, floorY - baseBottom, this.stoneMat, this.stoneMat, false);
    plinth.position.y = baseBottom;
    grp.add(plinth);

    // 2. Archetype wall & roof material styling
    let wallMat: THREE.Material;
    let roofMat: THREE.Material = this.roofRedMat;
    let signBg = '#1e293b';

    if (b.archetype === 'shuanglong_hotel' || b.archetype === 'shenglong_apartments' || b.archetype === 'hotel_wing') {
      const tex = this.createWindowGridTexture(5, 2, true, b.archetype === 'shenglong_apartments' ? '#ebe4d6' : '#ede4d5');
      wallMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 });
      roofMat = b.archetype === 'shenglong_apartments' ? this.roofSlateMat : this.roofRedMat;
      signBg = '#1e293b';
    } else if (b.archetype === 'summit_restaurant' || b.archetype === 'mountain_hut') {
      const tex = this.createWindowGridTexture(4, 1, true, '#7c4d2e');
      wallMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.68 });
      roofMat = this.roofRedMat;
      signBg = '#991b1b';
    } else if (b.archetype === 'reading_space') {
      const tex = this.createWindowGridTexture(4, 2, true, '#5e422c');
      wallMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 });
      roofMat = this.roofSlateMat;
      signBg = '#78350f';
    } else if (b.archetype === 'ski_storage') {
      const tex = this.createWindowGridTexture(4, 2, true, '#6d452c');
      wallMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.65 });
      roofMat = this.roofSlateMat;
      signBg = '#7f1d1d';
    } else {
      const tex = this.createWindowGridTexture(4, 2, true, '#e6ded0');
      wallMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.52 });
      roofMat = this.roofSlateMat;
      signBg = '#334155';
    }

    // Main extruded OSM polygon body
    const body = this.makeExtrudedMesh(shape, b.wallHeightM, wallMat, this.snowRoofMat, true);
    body.position.y = floorY;
    grp.add(body);

    // Timber cornice cap & stepped snow-covered roof cap matching exact polygon outline
    const cornice = this.makeExtrudedMesh(shape, 0.55, this.darkWoodMat, roofMat, false);
    cornice.position.y = floorY + b.wallHeightM - 0.1;
    grp.add(cornice);

    // Subtle stepped alpine roof parapet layer for rich silhouette on complex multi-wing polygons
    const roofRim = this.makeExtrudedMesh(shape, 0.85, roofMat, this.snowRoofMat, true);
    roofRim.position.y = floorY + b.wallHeightM + 0.4;
    grp.add(roofRim);

    // Oriented pitched snow roof over rectangular/main wings for iconic Chongli alpine silhouette
    if (
      b.archetype === 'summit_restaurant' ||
      b.archetype === 'mountain_hut' ||
      b.archetype === 'ski_storage' ||
      b.archetype === 'service_station'
    ) {
      const ob = this.getOrientedBounds(b.footprint, cx, cz, b.yaw);
      const rw = (ob.maxU - ob.minU) * 0.92;
      const rd = (ob.maxV - ob.minV) * 0.92;
      if (rw > 6 && rd > 4) {
        const roofRoot = new THREE.Group();
        const axisU = new THREE.Vector3(Math.sin(b.yaw), 0, Math.cos(b.yaw));
        const axisV = new THREE.Vector3(-Math.cos(b.yaw), 0, Math.sin(b.yaw));
        const mBasis = new THREE.Matrix4().makeBasis(axisU, new THREE.Vector3(0, 1, 0), axisV);
        roofRoot.quaternion.setFromRotationMatrix(mBasis);
        const uMid = 0.5 * (ob.minU + ob.maxU);
        const vMid = 0.5 * (ob.minV + ob.maxV);
        roofRoot.position.set(
          axisU.x * uMid + axisV.x * vMid,
          floorY + b.wallHeightM + 0.3,
          axisU.z * uMid + axisV.z * vMid
        );
        roofRoot.add(this.buildOrientedPitchedRoof(rw, rd, b.roofHeightM, roofMat, true));
        grp.add(roofRoot);
      }
    }

    // Facade signboard on major named landmarks
    const namedMajor = [
      'shuanglong-hotel',
      'shenglong-apartments',
      'summit-restaurant',
      'reading-space',
      'ski-storage',
      'west-station-6',
      'west-station-5',
    ];
    if (namedMajor.includes(b.id)) {
      const ob = this.getOrientedBounds(b.footprint, cx, cz, b.yaw);
      const sW = Math.min(20, Math.max(8, (ob.maxU - ob.minU) * 0.42));
      const sH = sW * 0.22;
      const signTex = this.createSignTexture(b.name, b.subtitle ?? '', signBg);
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(sW, sH, 0.35),
        new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.35 })
      );
      // Place on the slope-facing or longest outward face
      const axisU = new THREE.Vector3(Math.sin(b.yaw), 0, Math.cos(b.yaw));
      const axisV = new THREE.Vector3(-Math.cos(b.yaw), 0, Math.sin(b.yaw));
      const faceSign = b.archetype === 'summit_restaurant' || b.archetype === 'reading_space' ? (axisV.z < 0 ? 1 : -1) : (axisV.z > 0 ? 1 : -1);
      const distV = faceSign > 0 ? ob.maxV + 0.4 : ob.minV - 0.4;
      const uMid = 0.5 * (ob.minU + ob.maxU);
      const signRoot = new THREE.Group();
      signRoot.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(axisU, new THREE.Vector3(0, 1, 0), axisV));
      signRoot.position.set(
        axisU.x * uMid + axisV.x * distV,
        floorY + Math.min(b.wallHeightM - 1.2, b.stories > 3 ? b.wallHeightM - 2.4 : b.wallHeightM * 0.72),
        axisU.z * uMid + axisV.z * distV
      );
      signRoot.add(board);
      grp.add(signRoot);
    }

    // Outdoor ski racks for ski-storage wing next to 2索
    if (b.archetype === 'ski_storage') {
      const rack = this.buildSkiRack(5.2);
      rack.position.set(0, maxH + 0.1, 4.8);
      grp.add(rack);
    }

    this.query.registerPolygonCollider(
      b.id,
      b.footprint,
      baseBottom,
      floorY + b.wallHeightM + b.roofHeightM
    );
  }

  /** 1:1 Iconic Wanlong Honghualiang 2110.3m Summit Elevation Monument near summitSpawn. */
  private buildSummitMonument(): void {
    const [sx, , sz] = this.resort.summitSpawn;
    const mx = sx + 12.0;
    const mz = sz + 10.0;
    const my = this.query.sampleBaseHeight(mx, mz);

    const mon = new THREE.Group();
    mon.position.set(mx, my, mz);
    mon.rotation.y = Math.PI; // Facing downhill toward incoming skiers

    const base = new THREE.Mesh(new THREE.BoxGeometry(5.6, 1.8, 2.2), this.stoneMat);
    base.position.y = 0.4;
    base.castShadow = true;
    base.receiveShadow = true;

    const signTex = this.createSignTexture('红花梁 · 2110.3m', '万龙滑雪场最高点 · 崇礼', '#991b1b', '#fbbf24');
    const stele = new THREE.Mesh(
      new THREE.BoxGeometry(4.4, 2.4, 0.55),
      new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.38 })
    );
    stele.position.y = 2.45;
    stele.castShadow = true;

    const cap = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.25, 0.9), this.snowRoofMat);
    cap.position.y = 3.72;
    mon.add(base, stele, cap);
    this.group.add(mon);

    this.query.registerBuildingCollider('summit-monument', mx, mz, 3.0, 1.4, Math.PI, my, my + 4.0);
  }
}
