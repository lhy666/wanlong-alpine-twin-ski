import * as THREE from 'three';
import type { CameraMode, SkierState } from '../types/resort';
import { TerrainDataQuery } from '../physics/TerrainQuery';

/**
 * Motion-sickness-free velocity-aligned chase camera, dramatic low-angle
 * carving camera, and first-person goggle POV camera.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'chase';
  private smoothedYaw = 0;
  private initialized = false;
  private currentPos = new THREE.Vector3();
  private currentLook = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  snap(state: SkierState): void {
    this.smoothedYaw = state.velYaw;
    const fx = Math.sin(this.smoothedYaw);
    const fz = Math.cos(this.smoothedYaw);
    this.currentPos.set(state.x - fx * 9.5, state.y + 4.4, state.z - fz * 9.5);
    this.currentLook.set(state.x + fx * 6, state.y + 1.4, state.z + fz * 6);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
    this.initialized = true;
  }

  update(dt: number, state: SkierState, query: TerrainDataQuery): void {
    if (!this.initialized) this.snap(state);

    // Smooth yaw follow around velocity direction (prevents dizziness during short rapid turns!)
    const targetYaw = state.speed > 2.2 ? state.velYaw : state.skiYaw;
    let diff = targetYaw - this.smoothedYaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this.smoothedYaw += diff * Math.min(1, dt * (this.mode === 'fpv' ? 10 : 4.2));

    const fx = Math.sin(this.smoothedYaw);
    const fz = Math.cos(this.smoothedYaw);
    const rx = Math.cos(this.smoothedYaw);
    const rz = -Math.sin(this.smoothedYaw);

    const targetPos = new THREE.Vector3();
    const targetLook = new THREE.Vector3();
    let targetFov = 60;

    // Gimbal-smooth vertical follow: track quiet pelvisWorldY over moguls so camera glides steadily
    // while legs pump up & down beneath the skier like real piston shock absorbers!
    const trackY = state.surface === 'mogul' && !state.isAirborne ? state.pelvisWorldY : state.y;

    if (this.mode === 'chase') {
      const dist = 6.8 + Math.min(2.4, state.speed * 0.065);
      targetPos.set(state.x - fx * dist, trackY + 3.35, state.z - fz * dist);
      targetLook.set(state.x + fx * 6.5, trackY + 1.0, state.z + fz * 6.5);
      targetFov = 58 + Math.min(12, state.speedKmh * 0.14);
    } else if (this.mode === 'carve') {
      // Dramatic closer low-angle side-rear perspective highlighting sculpted IK legs, angulation & snow spray
      const sideBias = Math.sign(state.edgeAngle || 1) * 2.15;
      targetPos.set(state.x - fx * 4.6 + rx * sideBias, trackY + 1.75, state.z - fz * 4.6 + rz * sideBias);
      targetLook.set(state.x + fx * 3.2, trackY + 0.85, state.z + fz * 3.2);
      targetFov = 60 + Math.min(12, state.speedKmh * 0.13);
    } else {
      // First-person goggle POV
      const eyeY = state.y + 1.62 - state.kneeFlex * 0.25;
      targetPos.set(state.x + Math.sin(state.skiYaw) * 0.18, eyeY, state.z + Math.cos(state.skiYaw) * 0.18);
      targetLook.set(
        targetPos.x + Math.sin(state.skiYaw) * 14,
        eyeY + Math.tan(state.pitch) * 10 - 0.8,
        targetPos.z + Math.cos(state.skiYaw) * 14
      );
      targetFov = 74 + Math.min(12, state.speedKmh * 0.12);
    }

    // Prevent camera from clipping inside Longgong Hall, Hotel, or lift station walls
    if (this.mode !== 'fpv') {
      const anchorX = state.x;
      const anchorZ = state.z;
      const steps = 10;
      for (let i = 1; i <= steps; i++) {
        const f = i / steps;
        const sx = anchorX + (targetPos.x - anchorX) * f;
        const sz = anchorZ + (targetPos.z - anchorZ) * f;
        if (query.isInsideBuildingMargin(sx, sz, 0.9)) {
          const safeF = Math.max(0.18, (i - 1) / steps);
          targetPos.x = anchorX + (targetPos.x - anchorX) * safeF;
          targetPos.z = anchorZ + (targetPos.z - anchorZ) * safeF;
          targetPos.y = Math.max(targetPos.y, state.y + 2.6);
          break;
        }
      }
    }

    // Never clip beneath snow surface
    const minGround = query.sampleHeightWithMoguls(targetPos.x, targetPos.z) + 1.0;
    if (targetPos.y < minGround) targetPos.y = minGround;

    const k = this.mode === 'fpv' ? 1 : Math.min(1, dt * 8.5);
    this.currentPos.lerp(targetPos, k);
    this.currentLook.lerp(targetLook, Math.min(1, dt * 11));
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);

    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 5);
    this.camera.updateProjectionMatrix();
  }
}
