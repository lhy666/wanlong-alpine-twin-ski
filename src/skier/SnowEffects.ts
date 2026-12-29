import * as THREE from 'three';
import type { SkierState } from '../types/resort';
import type { TerrainDataQuery } from '../physics/TerrainQuery';

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  baseSize: number;
  grow: number;
  alpha: number;
}

/**
 * High-detail snow interaction & winter atmosphere:
 * - Terrain-hugged dual ski tracks: crisp carved railroad grooves with loaded-outside-ski
 *   contrast vs wider brushed skid/hockey-stop snow wakes.
 * - Custom GLSL ShaderMaterial soft expanding snow spray plumes (ice-crystal jet on carves,
 *   rooster-tail snow wall on skids/stops, pole-plant snow puffs).
 * - Gentle ambient falling Chongli diamond-dust snowflakes around the camera.
 */
export class SnowEffects {
  readonly group = new THREE.Group();

  // Ring buffer of dual track segments
  private readonly maxTrackSegs = 320;
  private readonly trackPos: Float32Array;
  private readonly trackCol: Float32Array;
  private readonly trackGeom = new THREE.BufferGeometry();
  private trackHead = 0;
  private hasPrev = false;
  private prevLX = 0;
  private prevLY = 0;
  private prevLZ = 0;
  private prevRX = 0;
  private prevRY = 0;
  private prevRZ = 0;
  private prevLeftX = 1;
  private prevLeftZ = 0;

  // Dynamic snow spray particles with per-particle size & alpha fade
  private readonly maxParticles = 420;
  private readonly particles: Particle[] = [];
  private readonly pPos: Float32Array;
  private readonly pSize: Float32Array;
  private readonly pAlpha: Float32Array;
  private readonly pGeom = new THREE.BufferGeometry();
  private emitAccum = 0;
  private prevPoleTimer = 0;

  // Ambient drifting mountain snowfall around camera
  private readonly ambientCount = 160;
  private readonly ambPos: Float32Array;
  private readonly ambGeom = new THREE.BufferGeometry();
  private readonly ambVel: Float32Array;

  constructor() {
    const vertsPerSeg = 12; // 2 skis * 2 tris * 3 verts
    this.trackPos = new Float32Array(this.maxTrackSegs * vertsPerSeg * 3);
    this.trackCol = new Float32Array(this.maxTrackSegs * vertsPerSeg * 3);
    this.trackGeom.setAttribute('position', new THREE.BufferAttribute(this.trackPos, 3));
    this.trackGeom.setAttribute('color', new THREE.BufferAttribute(this.trackCol, 3));
    const trackMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const trackMesh = new THREE.Mesh(this.trackGeom, trackMat);
    trackMesh.frustumCulled = false;
    this.group.add(trackMesh);

    // Shader-driven soft expanding snow spray plumes
    this.pPos = new Float32Array(this.maxParticles * 3);
    this.pSize = new Float32Array(this.maxParticles);
    this.pAlpha = new Float32Array(this.maxParticles);
    this.pGeom.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    this.pGeom.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1));
    this.pGeom.setAttribute('aAlpha', new THREE.BufferAttribute(this.pAlpha, 1));

    const sprayMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uScale: { value: 380.0 },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        varying float vAlpha;
        uniform float uScale;
        void main() {
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (uScale / max(1.0, -mv.z)), 1.0, 96.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c);
          if (d > 0.5) discard;
          float soft = pow(max(0.0, 1.0 - d * 2.0), 1.7);
          vec3 col = mix(vec3(0.84, 0.92, 0.99), vec3(1.0), soft);
          gl_FragColor = vec4(col, soft * vAlpha);
        }
      `,
    });
    const pts = new THREE.Points(this.pGeom, sprayMat);
    pts.frustumCulled = false;
    this.group.add(pts);

    // Ambient diamond-dust snowfall
    this.ambPos = new Float32Array(this.ambientCount * 3);
    this.ambVel = new Float32Array(this.ambientCount * 3);
    for (let i = 0; i < this.ambientCount; i++) {
      this.ambPos[i * 3] = (Math.random() - 0.5) * 44;
      this.ambPos[i * 3 + 1] = Math.random() * 18 - 2;
      this.ambPos[i * 3 + 2] = (Math.random() - 0.5) * 44;
      this.ambVel[i * 3] = (Math.random() - 0.5) * 0.6;
      this.ambVel[i * 3 + 1] = -(0.9 + Math.random() * 1.1);
      this.ambVel[i * 3 + 2] = (Math.random() - 0.5) * 0.6;
    }
    this.ambGeom.setAttribute('position', new THREE.BufferAttribute(this.ambPos, 3));
    const ambTexCanvas = document.createElement('canvas');
    ambTexCanvas.width = 32;
    ambTexCanvas.height = 32;
    const actx = ambTexCanvas.getContext('2d')!;
    const agrad = actx.createRadialGradient(16, 16, 1, 16, 16, 16);
    agrad.addColorStop(0, 'rgba(255,255,255,1)');
    agrad.addColorStop(0.5, 'rgba(240,248,255,0.65)');
    agrad.addColorStop(1, 'rgba(240,248,255,0)');
    actx.fillStyle = agrad;
    actx.fillRect(0, 0, 32, 32);
    const ambMat = new THREE.PointsMaterial({
      color: 0xffffff,
      map: new THREE.CanvasTexture(ambTexCanvas),
      size: 0.19,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    const ambPts = new THREE.Points(this.ambGeom, ambMat);
    ambPts.frustumCulled = false;
    this.group.add(ambPts);
  }

  clearTracks(): void {
    this.trackPos.fill(0);
    this.trackGeom.attributes.position.needsUpdate = true;
    this.hasPrev = false;
    this.particles.length = 0;
  }

  update(dt: number, state: SkierState, query: TerrainDataQuery, cameraPos?: THREE.Vector3): void {
    const leftX = Math.cos(state.skiYaw);
    const leftZ = -Math.sin(state.skiYaw);
    const fwdX = Math.sin(state.skiYaw);
    const fwdZ = Math.cos(state.skiYaw);

    // 1. Exact terrain-hugged dual ski tracks (aligned with dynamic carving vs narrow mogul stance!)
    const halfStance = THREE.MathUtils.lerp(0.132, 0.084, state.mogulStanceProgress);
    const lx = state.x + leftX * halfStance;
    const lz = state.z + leftZ * halfStance;
    const rx = state.x - leftX * halfStance;
    const rz = state.z - leftZ * halfStance;

    // Raise tracks slightly on curved moguls so grooves never clip into rounded bump crests
    const mogLift = state.surface === 'mogul' ? 0.036 : 0.028;
    const minSegDist = state.surface === 'mogul' ? 0.20 : 0.35;
    if (!state.isAirborne && state.speed > 1.6) {
      const ly = query.sampleHeightWithMoguls(lx, lz) + mogLift;
      const ry = query.sampleHeightWithMoguls(rx, rz) + mogLift;
      if (this.hasPrev) {
        const dist = Math.hypot(lx - this.prevLX, lz - this.prevLZ);
        if (dist >= minSegDist && dist < 8.0) {
          this.appendTrackQuad(
            this.prevLX, this.prevLY, this.prevLZ,
            this.prevRX, this.prevRY, this.prevRZ,
            this.prevLeftX, this.prevLeftZ,
            lx, ly, lz,
            rx, ry, rz,
            leftX, leftZ,
            state
          );
          this.prevLX = lx; this.prevLY = ly; this.prevLZ = lz;
          this.prevRX = rx; this.prevRY = ry; this.prevRZ = rz;
          this.prevLeftX = leftX; this.prevLeftZ = leftZ;
        } else if (dist >= 8.0) {
          this.prevLX = lx; this.prevLY = ly; this.prevLZ = lz;
          this.prevRX = rx; this.prevRY = ry; this.prevRZ = rz;
          this.prevLeftX = leftX; this.prevLeftZ = leftZ;
        }
      } else {
        this.hasPrev = true;
        this.prevLX = lx; this.prevLY = ly; this.prevLZ = lz;
        this.prevRX = rx; this.prevRY = ry; this.prevRZ = rz;
        this.prevLeftX = leftX; this.prevLeftZ = leftZ;
      }
    } else {
      this.hasPrev = false;
    }

    // 2. Emit pole-plant snow puff when pole hits snow
    if (state.polePlantTimer > 0.22 && this.prevPoleTimer <= 0.22 && !state.isAirborne) {
      const side = state.polePlantSide === -1 ? 1 : -1; // -1 = left (+X)
      const px = state.x + leftX * side * 0.65 + fwdX * 0.72;
      const pz = state.z + leftZ * side * 0.65 + fwdZ * 0.72;
      const py = query.sampleHeightWithMoguls(px, pz) + 0.08;
      for (let k = 0; k < 6 && this.particles.length < this.maxParticles; k++) {
        this.particles.push({
          x: px, y: py, z: pz,
          vx: (Math.random() - 0.5) * 1.6,
          vy: 0.9 + Math.random() * 1.4,
          vz: (Math.random() - 0.5) * 1.6,
          life: 0,
          maxLife: 0.35 + Math.random() * 0.2,
          baseSize: 0.22,
          grow: 0.48,
          alpha: 0.65,
        });
      }
    }
    this.prevPoleTimer = state.polePlantTimer;

    // 3. Emit dynamic multi-layer ski spray (carving ice jet vs skidding snow wall)
    const isCarving = state.carvingPurity >= 66 && !state.isBraking;
    const slipBoost = Math.min(2.2, state.absSlipDeg / 15);
    const edgeBoost = state.edgeAngleDeg / 32;
    const powderBoost = state.surface === 'tree' ? 1.85 : state.surface === 'mogul' ? 1.35 : 1.0;
    const brakeBoost = state.isBraking ? 2.4 : 1.0;

    const rate =
      state.isAirborne || state.speed < 2.0
        ? 0
        : (10 + (slipBoost * 46 + edgeBoost * 28) * (state.speed / 12)) *
          powderBoost *
          brakeBoost *
          (state.crestPivotActive ? 1.45 : 1.0);

    this.emitAccum += rate * dt;
    while (this.emitAccum >= 1 && this.particles.length < this.maxParticles) {
      this.emitAccum -= 1;
      // Right turn (edgeAngle > 0) pushes snow outward to the LEFT (+leftX, +leftZ)
      const sprayOut = state.edgeAngle >= 0 ? 1 : -1;
      const sx = leftX * sprayOut;
      const sz = leftZ * sprayOut;
      // Emit near loaded outside ski edge
      const originX = state.edgeAngle >= 0 ? lx : rx;
      const originZ = state.edgeAngle >= 0 ? lz : rz;
      const originY = query.sampleHeightWithMoguls(originX, originZ) + 0.08;
      const along = (Math.random() - 0.5) * (isCarving ? 0.5 : 1.35);
      const pow = isCarving ? 1.6 + Math.random() * 2.4 : 2.2 + Math.random() * (3.2 + slipBoost * 3.8);

      this.particles.push({
        x: originX + fwdX * along,
        y: originY,
        z: originZ + fwdZ * along,
        vx: sx * pow + (Math.random() - 0.5) * 1.4,
        vy: isCarving ? 0.7 + Math.random() * 1.2 : 1.5 + Math.random() * (2.2 + (state.isBraking ? 1.5 : 0)),
        vz: sz * pow + (Math.random() - 0.5) * 1.4,
        life: 0,
        maxLife: isCarving ? 0.36 + Math.random() * 0.28 : 0.52 + Math.random() * 0.45,
        baseSize: isCarving ? 0.24 : 0.40,
        grow: isCarving ? 0.75 : 1.35,
        alpha: isCarving ? 0.58 : 0.72,
      });
    }

    // Advance spray particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy -= 6.8 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vx *= 0.955;
      p.vz *= 0.955;
    }

    for (let i = 0; i < this.maxParticles; i++) {
      if (i < this.particles.length) {
        const p = this.particles[i];
        const t = p.life / p.maxLife;
        this.pPos[i * 3] = p.x;
        this.pPos[i * 3 + 1] = p.y;
        this.pPos[i * 3 + 2] = p.z;
        this.pSize[i] = p.baseSize + p.grow * t;
        this.pAlpha[i] = p.alpha * (1 - t) * (t < 0.12 ? t / 0.12 : 1);
      } else {
        this.pPos[i * 3] = 0;
        this.pPos[i * 3 + 1] = -9999;
        this.pPos[i * 3 + 2] = 0;
        this.pSize[i] = 0;
        this.pAlpha[i] = 0;
      }
    }
    this.pGeom.attributes.position.needsUpdate = true;
    this.pGeom.attributes.aSize.needsUpdate = true;
    this.pGeom.attributes.aAlpha.needsUpdate = true;

    // 4. Advance ambient snowfall around camera / skier
    const cx = cameraPos ? cameraPos.x : state.x;
    const cy = cameraPos ? cameraPos.y : state.y + 4;
    const cz = cameraPos ? cameraPos.z : state.z;
    for (let i = 0; i < this.ambientCount; i++) {
      let ax = this.ambPos[i * 3] + this.ambVel[i * 3] * dt;
      let ay = this.ambPos[i * 3 + 1] + this.ambVel[i * 3 + 1] * dt;
      let az = this.ambPos[i * 3 + 2] + this.ambVel[i * 3 + 2] * dt;
      // Wrap smoothly inside box around camera
      if (ax - cx > 22) ax -= 44;
      if (ax - cx < -22) ax += 44;
      if (az - cz > 22) az -= 44;
      if (az - cz < -22) az += 44;
      if (ay - cy < -6) ay = cy + 12;
      if (ay - cy > 14) ay = cy - 4;
      this.ambPos[i * 3] = ax;
      this.ambPos[i * 3 + 1] = ay;
      this.ambPos[i * 3 + 2] = az;
    }
    this.ambGeom.attributes.position.needsUpdate = true;
  }

  private appendTrackQuad(
    lx0: number, ly0: number, lz0: number,
    rx0: number, ry0: number, rz0: number,
    nx0: number, nz0: number,
    lx1: number, ly1: number, lz1: number,
    rx1: number, ry1: number, rz1: number,
    nx1: number, nz1: number,
    state: SkierState
  ): void {
    const isCarving = state.carvingPurity >= 65 && !state.isBraking;
    // Loaded outside ski digs deeper crisp blue groove on turns!
    const loadR = state.edgeAngle < -0.15 ? 1.0 : 0.72;
    const loadL = state.edgeAngle > 0.15 ? 1.0 : 0.72;
    // On mogul domes keep dual tracks slender (no ugly rectangular wide patches sticking out of curved bumps!)
    const skidHalfW =
      state.surface === 'mogul'
        ? Math.min(0.072, 0.045 + state.absSlipDeg * 0.0012)
        : Math.min(0.42, 0.14 + state.absSlipDeg * 0.0085 + (state.isBraking ? 0.12 : 0));

    const writeBand = (
      x0: number, y0: number, z0: number,
      x1: number, y1: number, z1: number,
      halfW: number,
      cr: number, cg: number, cb: number,
      outOffset: number
    ) => {
      const ax = x0 - nx0 * halfW;
      const az = z0 - nz0 * halfW;
      const bx = x0 + nx0 * halfW;
      const bz = z0 + nz0 * halfW;
      const cx = x1 - nx1 * halfW;
      const cz = z1 - nz1 * halfW;
      const dx = x1 + nx1 * halfW;
      const dz = z1 + nz1 * halfW;
      const verts = [ax, y0, az, bx, y0, bz, cx, y1, cz, bx, y0, bz, dx, y1, dz, cx, y1, cz];
      let p = outOffset;
      for (let k = 0; k < verts.length; k += 3) {
        this.trackPos[p] = verts[k];
        this.trackPos[p + 1] = verts[k + 1];
        this.trackPos[p + 2] = verts[k + 2];
        this.trackCol[p] = cr;
        this.trackCol[p + 1] = cg;
        this.trackCol[p + 2] = cb;
        p += 3;
      }
    };

    const baseOff = this.trackHead * 12 * 3;
    const hwL = isCarving ? 0.044 : skidHalfW;
    const hwR = isCarving ? 0.044 : skidHalfW;

    // Darker icy-blue groove for loaded carving rail, softer wide brushed wake for skidding
    const crL = isCarving ? (1 - 0.56 * loadL) : 0.72;
    const cgL = isCarving ? (1 - 0.36 * loadL) : 0.83;
    const cbL = isCarving ? (1 - 0.14 * loadL) : 0.94;
    const crR = isCarving ? (1 - 0.56 * loadR) : 0.72;
    const cgR = isCarving ? (1 - 0.36 * loadR) : 0.83;
    const cbR = isCarving ? (1 - 0.14 * loadR) : 0.94;

    writeBand(lx0, ly0, lz0, lx1, ly1, lz1, hwL, crL, cgL, cbL, baseOff);
    writeBand(rx0, ry0, rz0, rx1, ry1, rz1, hwR, crR, cgR, cbR, baseOff + 18);

    this.trackHead = (this.trackHead + 1) % this.maxTrackSegs;
    this.trackGeom.attributes.position.needsUpdate = true;
    this.trackGeom.attributes.color.needsUpdate = true;
  }
}
