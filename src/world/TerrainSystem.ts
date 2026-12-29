import * as THREE from 'three';
import type { ResortData } from '../types/resort';
import { TerrainDataQuery } from '../physics/TerrainQuery';

/**
 * Generates the real 3D Wanlong mountain mesh from the baked Float32 DEM,
 * overlays crisp corduroy shading on groomed trails, builds high-resolution
 * 3D sculpted mogul ribbon meshes (0.75m vertex step) for all 5 mogul zones,
 * and adds distant Chongli mountain skirts so the horizon feels seamless.
 */
export class TerrainSystem {
  readonly group = new THREE.Group();
  readonly query: TerrainDataQuery;
  readonly resort: ResortData;

  constructor(resort: ResortData, dem: Float32Array) {
    this.resort = resort;
    this.query = new TerrainDataQuery(resort, dem);

    this.buildMainTerrainMesh();
    this.buildMogulRibbons();
    this.buildDistantMountains();
  }

  private buildMainTerrainMesh(): void {
    const b = this.resort.bounds;
    const nx = b.nx;
    const nz = b.nz;
    const widthX = b.maxX - b.minX;
    const widthZ = b.maxZ - b.minZ;

    const geom = new THREE.BufferGeometry();
    const vertCount = nx * nz;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    const colSnow = new THREE.Color('#f2f6fb');
    const colGroomedEasy = new THREE.Color('#e8f7f0');
    const colGroomedMid = new THREE.Color('#e6f1fc');
    const colGroomedAdv = new THREE.Color('#dce6f2');
    const colTreePowder = new THREE.Color('#cfdce9');
    const colRockSlope = new THREE.Color('#7f8a96');
    const colRidge = new THREE.Color('#b6c4d4');
    const tmp = new THREE.Color();

    for (let iz = 0; iz < nz; iz++) {
      const vz = iz / (nz - 1);
      const wz = b.minZ + vz * widthZ;
      for (let ix = 0; ix < nx; ix++) {
        const vx = ix / (nx - 1);
        const wx = b.minX + vx * widthX;
        const idx = iz * nx + ix;
        const wy = this.query.dem[idx];

        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;

        uvs[idx * 2] = vx * 24;
        uvs[idx * 2 + 1] = vz * 18;

        // Sample approximate slope from grid neighbors
        const hL = this.query.dem[iz * nx + Math.max(0, ix - 1)];
        const hR = this.query.dem[iz * nx + Math.min(nx - 1, ix + 1)];
        const hD = this.query.dem[Math.max(0, iz - 1) * nx + ix];
        const hU = this.query.dem[Math.min(nz - 1, iz + 1) * nx + ix];
        const dx = (widthX / (nx - 1)) * 2;
        const dz = (widthZ / (nz - 1)) * 2;
        const grad = Math.hypot((hR - hL) / dx, (hU - hD) / dz);
        const slopeDeg = (Math.atan(grad) * 180) / Math.PI;

        const nearest = this.query.findNearestTrail(wx, wz);
        const onTrail = nearest.trailIdx >= 0 && nearest.dist <= nearest.halfWidth + 2.5;
        const onEdge = nearest.trailIdx >= 0 && nearest.dist <= nearest.halfWidth + 10;
        const inTreeZone = this.query.findTreeZone(wx, wz) >= 0;

        if (onTrail) {
          const diff = this.resort.trails[nearest.trailIdx].difficulty;
          if (diff === 'easy') tmp.copy(colGroomedEasy);
          else if (diff === 'intermediate') tmp.copy(colGroomedMid);
          else tmp.copy(colGroomedAdv);
          // Subtle blue-white corduroy shading so groomed pistes pop clearly against off-piste
          const stripe = 0.96 + 0.04 * Math.sin(wx * 1.1 + wz * 0.35);
          tmp.multiplyScalar(stripe);
        } else if (onEdge) {
          const t = (nearest.dist - (nearest.halfWidth + 2.5)) / 7.5;
          tmp.copy(colGroomedMid).lerp(colSnow, Math.min(1, Math.max(0, t)));
        } else if (inTreeZone) {
          tmp.copy(colTreePowder);
          // Slightly cooler blue-grey under powder glade canopy
          const n = 0.95 + 0.05 * Math.sin(wx * 0.08) * Math.cos(wz * 0.08);
          tmp.multiplyScalar(n);
        } else {
          tmp.copy(colSnow);
          if (slopeDeg > 30) {
            const rAmt = Math.min(0.68, (slopeDeg - 30) / 18);
            tmp.lerp(colRockSlope, rAmt);
          } else if (slopeDeg > 23) {
            const rAmt = Math.min(0.28, (slopeDeg - 23) / 14);
            tmp.lerp(colRidge, rAmt);
          }
          // High elevation frosty tone on Honghualiang summit ridge
          if (wy + b.elevOffset > 2010) {
            tmp.lerp(new THREE.Color('#ffffff'), 0.25);
          }
        }

        colors[idx * 3] = tmp.r;
        colors[idx * 3 + 1] = tmp.g;
        colors[idx * 3 + 2] = tmp.b;
      }
    }

    const indices: number[] = [];
    for (let iz = 0; iz < nz - 1; iz++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        const a = iz * nx + ix;
        const b1 = a + 1;
        const c = a + nx;
        const d = c + 1;
        // Winding order so normal points UP (+Y)
        indices.push(a, c, b1);
        indices.push(b1, c, d);
      }
    }

    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.Uint32BufferAttribute(indices, 1));
    geom.computeVertexNormals();

    // Generate crisp procedural corduroy/sparkle snow bump texture + near-field ice-crystal glints
    const bumpTex = this.createSnowBumpTexture();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.64,
      metalness: 0.05,
      bumpMap: bumpTex,
      bumpScale: 0.22,
    });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vWorldPosSnow;'
        )
        .replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvWorldPosSnow = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vWorldPosSnow;
           float snowHash(vec2 p) {
             return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
           }`
        )
        .replace(
          '#include <dithering_fragment>',
          `float distCam = length(cameraPosition - vWorldPosSnow);
           float nearFade = 1.0 - smoothstep(10.0, 68.0, distCam);
           vec2 pCell = vWorldPosSnow.xz * 12.0;
           vec2 iCell = floor(pCell);
           vec2 fCell = fract(pCell) - 0.5;
           float h = snowHash(iCell);
           // Crisp pinpoint diamond-dust sparkle instead of coarse square cells!
           float dotMask = smoothstep(0.32, 0.04, length(fCell));
           float glint = smoothstep(0.965, 0.999, h) * dotMask * nearFade;
           float cordMicro = sin(vWorldPosSnow.x * 8.5 + vWorldPosSnow.z * 2.1) * 0.011 * nearFade;
           gl_FragColor.rgb += vec3(glint * 0.28 + cordMicro);
           #include <dithering_fragment>`
        );
    };

    const mesh = new THREE.Mesh(geom, mat);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.group.add(mesh);

    // Subtle groomed ribbon decals along trail borders for extra clarity from aerial views
    this.buildTrailEdgeLines();
  }

  private createSnowBumpTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        const corduroy = Math.sin((x / size) * Math.PI * 32) * 28;
        const grain = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
        const v = Math.max(0, Math.min(255, Math.round(128 + corduroy + (Math.abs(grain) - 0.5) * 32)));
        img.data[i] = v;
        img.data[i + 1] = v;
        img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(96, 72);
    return tex;
  }

  private buildTrailEdgeLines(): void {
    // Render crisp subtle snowcat-groomed edge indicators for each trail using thin elevated strips
    const diffColors: Record<string, number> = {
      easy: 0x22c55e,
      intermediate: 0x2563eb,
      advanced: 0x0f172a,
      expert: 0xdc2626,
    };

    for (const trail of this.resort.trails) {
      const color = diffColors[trail.difficulty] ?? 0x2563eb;
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.42,
      });

      const leftPts: THREE.Vector3[] = [];
      const rightPts: THREE.Vector3[] = [];
      const pts = trail.points;
      const hw = trail.width * 0.5;

      for (let i = 0; i < pts.length; i++) {
        const p0 = pts[Math.max(0, i - 1)];
        const p1 = pts[Math.min(pts.length - 1, i + 1)];
        const tx = p1[0] - p0[0];
        const tz = p1[2] - p0[2];
        const L = Math.hypot(tx, tz) || 1;
        const nx = -tz / L;
        const nz = tx / L;

        const lx = pts[i][0] - nx * hw;
        const lz = pts[i][2] - nz * hw;
        const rx = pts[i][0] + nx * hw;
        const rz = pts[i][2] + nz * hw;
        leftPts.push(new THREE.Vector3(lx, this.query.sampleBaseHeight(lx, lz) + 0.14, lz));
        rightPts.push(new THREE.Vector3(rx, this.query.sampleBaseHeight(rx, rz) + 0.14, rz));
      }

      this.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(leftPts), mat));
      this.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(rightPts), mat));
    }
  }

  private buildMogulRibbons(): void {
    // High-resolution smooth sculpted asymmetric mogul field meshes (0.42m x 0.38m step)
    // matching query.sampleMogulOffset(x, z) exactly — rounded domes + continuous U-shaped troughs!
    const crestColor = new THREE.Color('#ffffff');
    const impactFaceColor = new THREE.Color('#e2effb');
    const troughColor = new THREE.Color('#96badf');
    const edgeBlendColor = new THREE.Color('#dce8f4');
    const tmp = new THREE.Color();

    for (const mz of this.resort.mogulZones) {
      const pts = mz.points;
      if (pts.length < 2) continue;

      const cum: number[] = [0];
      for (let i = 1; i < pts.length; i++) {
        cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]));
      }
      const totalLen = cum[cum.length - 1];
      const stepU = 0.42;
      const nU = Math.min(1100, Math.max(24, Math.floor(totalLen / stepU)));
      const hw = mz.width * 0.5;
      const stepV = 0.38;
      const nV = Math.max(18, Math.floor(mz.width / stepV));

      const positions: number[] = [];
      const colors: number[] = [];
      const indices: number[] = [];

      let segIdx = 0;
      for (let iu = 0; iu <= nU; iu++) {
        const d = (totalLen * iu) / nU;
        while (segIdx < cum.length - 2 && cum[segIdx + 1] < d) segIdx++;
        const segLen = Math.max(1e-5, cum[segIdx + 1] - cum[segIdx]);
        const t = (d - cum[segIdx]) / segLen;
        const a = pts[segIdx];
        const b = pts[segIdx + 1];
        const cx = a[0] + (b[0] - a[0]) * t;
        const cz = a[2] + (b[2] - a[2]) * t;
        const tx = (b[0] - a[0]) / segLen;
        const tz = (b[2] - a[2]) / segLen;
        const nx = -tz;
        const nz = tx;

        for (let iv = 0; iv <= nV; iv++) {
          const lat = -hw + (mz.width * iv) / nV;
          const wx = cx + nx * lat;
          const wz = cz + nz * lat;
          const baseH = this.query.sampleBaseHeight(wx, wz);
          const mog = this.query.sampleMogulOffset(wx, wz);
          // Slight +0.03 lift so ribbon sits cleanly above the coarse 8.4m DEM triangles
          const wy = baseH + mog.heightOffset + 0.03;
          positions.push(wx, wy, wz);

          // Rich 3-tone shading: scraped icy-blue trough -> cool impact face -> bright sunlit dome crest
          const c01 = (mog.crestFactor + 1) * 0.5;
          if (c01 < 0.48) {
            tmp.copy(troughColor).lerp(impactFaceColor, c01 / 0.48);
          } else {
            tmp.copy(impactFaceColor).lerp(crestColor, (c01 - 0.48) / 0.52);
          }
          tmp.lerp(edgeBlendColor, (1 - mog.weight) * 0.85);
          colors.push(tmp.r, tmp.g, tmp.b);
        }
      }

      const row = nV + 1;
      for (let iu = 0; iu < nU; iu++) {
        for (let iv = 0; iv < nV; iv++) {
          const a = iu * row + iv;
          const b = a + 1;
          const c = a + row;
          const d = c + 1;
          indices.push(a, b, c);
          indices.push(b, d, c);
        }
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geom.setIndex(indices);
      geom.computeVertexNormals();

      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.58,
        metalness: 0.06,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      this.group.add(mesh);
    }
  }

  private buildDistantMountains(): void {
    // Ring of distant Chongli peaks around the playable resort bounds
    const segs = 72;
    const innerR = 2150;
    const outerR = 4600;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const lowCol = new THREE.Color('#c8d9ec');
    const highCol = new THREE.Color('#eef5fc');
    const c = new THREE.Color();

    for (let i = 0; i <= segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const ridgeH =
        210 +
        140 * Math.sin(ang * 3 + 0.6) +
        95 * Math.cos(ang * 7 - 0.8) +
        60 * Math.sin(ang * 13);
      // Inner vertex tucked slightly below resort rim
      positions.push(cosA * innerR, 40, sinA * innerR);
      c.copy(lowCol);
      colors.push(c.r, c.g, c.b);
      // Outer peak vertex
      const peakY = Math.max(240, ridgeH + (sinA > 0 ? 290 : 120));
      positions.push(cosA * outerR, peakY, sinA * outerR);
      c.copy(highCol).lerp(lowCol, 0.25);
      colors.push(c.r, c.g, c.b);
    }

    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      const b = a + 1;
      const c1 = a + 2;
      const d = a + 3;
      indices.push(a, c1, b);
      indices.push(b, c1, d);
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0,
    });
    this.group.add(new THREE.Mesh(geom, mat));
  }
}
