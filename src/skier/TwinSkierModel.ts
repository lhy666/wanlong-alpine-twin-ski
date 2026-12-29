import * as THREE from 'three';
import type { SkierState } from '../types/resort';
import type { TerrainDataQuery } from '../physics/TerrainQuery';

export const SKI_HALF_STANCE = 0.132;
export const MOGUL_HALF_STANCE = 0.084;
export const SKI_SAMPLE_OFFSETS = [-0.74, -0.37, 0.0, 0.39, 0.78] as const;

/**
 * 5-point convex-hull tangent ski support solver.
 * Guarantees ZERO ski clipping through steep rounded mogul domes while naturally
 * bridging tips & tails in mid-air when pivoted atop a crest!
 */
export function solveConvexSkiSupport(
  heights: readonly number[],
  offsets: readonly number[] = SKI_SAMPLE_OFFSETS
): { centerHeight: number; pitch: number } {
  const n = heights.length;
  const hTail = heights[0];
  const hTip = heights[n - 1];
  const span = offsets[n - 1] - offsets[0];
  // Rx(+pitch): tip (+offset) drops by -offset * sin(pitch)
  const pitch = Math.atan2(hTail - hTip, Math.max(0.1, span));
  const sinP = Math.sin(pitch);

  // Raise centerHeight so EVERY sample point k satisfies:
  //   centerHeight - offsets[k] * sin(pitch) >= heights[k]
  let maxNeeded = -Infinity;
  for (let i = 0; i < n; i++) {
    const needed = heights[i] + offsets[i] * sinP;
    if (needed > maxNeeded) maxNeeded = needed;
  }
  return { centerHeight: maxNeeded + 0.016, pitch };
}
export const THIGH_LEN = 0.41;
export const SHIN_LEN = 0.40;
export const MAX_LEG_REACH = 0.782;

/**
 * Analytical 3D Two-Bone IK solver using the law of cosines.
 * Given hip position, ankle position, knee pole direction, thighLen, and shinLen,
 * returns the exact world/local knee joint position such that:
 *   |knee - hip| == thighLen   AND   |ankle - knee| == shinLen
 * (whenever the target is within reachable range).
 */
export function solveTwoBoneIK(
  hip: THREE.Vector3,
  ankle: THREE.Vector3,
  poleDir: THREE.Vector3,
  thighLen = THIGH_LEN,
  shinLen = SHIN_LEN
): THREE.Vector3 {
  const diff = ankle.clone().sub(hip);
  const rawDist = diff.length();
  const maxDist = thighLen + shinLen - 0.002;
  const minDist = Math.max(0.2, Math.abs(thighLen - shinLen) + 0.04);
  const dist = THREE.MathUtils.clamp(rawDist, minDist, maxDist);

  const e1 = rawDist > 1e-5 ? diff.divideScalar(rawDist) : new THREE.Vector3(0, -1, 0);

  // Gram-Schmidt orthogonalize poleDir against e1 to get the knee bend forward axis e2
  const e2 = poleDir.clone().addScaledVector(e1, -poleDir.dot(e1));
  if (e2.lengthSq() < 1e-6) {
    e2.set(0, 0, 1).addScaledVector(e1, -e1.z);
  }
  e2.normalize();

  const cosTheta = THREE.MathUtils.clamp(
    (thighLen * thighLen + dist * dist - shinLen * shinLen) / (2 * thighLen * dist),
    -1,
    1
  );
  const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));

  return hip
    .clone()
    .addScaledVector(e1, thighLen * cosTheta)
    .addScaledVector(e2, thighLen * sinTheta);
}

interface SkiAssembly {
  skiRoot: THREE.Group;
  skiBody: THREE.Group;
  tipTip: THREE.Group;
  ankleSocket: THREE.Object3D;
}

interface LimbMeshes {
  thighBone: THREE.Group;
  kneeJoint: THREE.Mesh;
  shinBone: THREE.Group;
}

/**
 * High-detail articulated twin-ski (alpine carving / all-mountain) 3D skier.
 * Coordinate frame (right-handed):
 *   local +Z = ski tip (forward), -Z = ski tail (backward)
 *   local +Y = up
 *   local +X = skier LEFT (left ski at +0.132), -X = skier RIGHT (right ski at -0.132)
 *
 * Sign conventions:
 *   Rx(+pitch): rotates +Z tip DOWNWARD -> downhill (tipH < tailH) uses pitch > 0!
 *   Rz(+edge):  rotates +Y up toward -X (RIGHT) -> right turn (steer > 0, edgeAngle > 0) leans RIGHT!
 *
 * Lower limbs use exact analytical 2-bone IK linking hip sockets on the pelvis directly
 * to ankle sockets inside the ski boots, eliminating any leg dislocation or floating gap
 * at extreme carving angles or on steep 3D mogul fields.
 */
export class TwinSkierModel {
  readonly root = new THREE.Group();
  private readonly pelvisPivot = new THREE.Group();
  private readonly leftHipSocket = new THREE.Object3D();
  private readonly rightHipSocket = new THREE.Object3D();
  private readonly waistPivot = new THREE.Group();
  private readonly chestPivot = new THREE.Group();
  private readonly headPivot = new THREE.Group();

  private readonly leftArmPivot = new THREE.Group();
  private readonly leftForePivot = new THREE.Group();
  private readonly rightArmPivot = new THREE.Group();
  private readonly rightForePivot = new THREE.Group();
  private readonly leftPolePivot = new THREE.Group();
  private readonly rightPolePivot = new THREE.Group();

  private readonly scarfChainL: THREE.Group[] = [];
  private readonly scarfChainR: THREE.Group[] = [];

  private readonly leftSki: SkiAssembly;
  private readonly rightSki: SkiAssembly;
  private readonly leftLimb: LimbMeshes;
  private readonly rightLimb: LimbMeshes;

  private prevAirborne = false;
  private landingComp = 0;
  private animTime = 0;

  // Scratch vectors to avoid per-frame allocations
  private readonly tmpAnkleL = new THREE.Vector3();
  private readonly tmpAnkleR = new THREE.Vector3();
  private readonly tmpHipL = new THREE.Vector3();
  private readonly tmpHipR = new THREE.Vector3();
  private readonly tmpPoleDir = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();

  constructor() {
    // Materials
    const skiTopMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      roughness: 0.22,
      metalness: 0.35,
    });
    const skiStripeMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.2,
      metalness: 0.2,
    });
    const skiGoldMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.24,
      metalness: 0.65,
    });
    const skiBaseMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.32 });
    const steelEdgeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.14,
      metalness: 0.9,
    });
    const bindMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.32,
      metalness: 0.55,
    });
    const bootShellMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.28 });
    const bootCuffMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.38 });
    const buckleMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.85, roughness: 0.2 });

    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1b2434, roughness: 0.72 });
    const kneePadMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.58 });
    const gaiterMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.65 });
    const jacketBlue = new THREE.MeshStandardMaterial({ color: 0x0269a4, roughness: 0.48 });
    const jacketNavy = new THREE.MeshStandardMaterial({ color: 0x0f2b46, roughness: 0.55 });
    const jacketWhite = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.46 });
    const accentOrange = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.44 });
    const scarfMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.82 });
    const helmetMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.16,
      metalness: 0.22,
    });
    const balaclavaMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85 });
    const goggleLensMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x7c2d12,
      emissiveIntensity: 0.2,
      roughness: 0.05,
      metalness: 0.95,
    });
    const strapMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.65 });
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.58 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.82, roughness: 0.18 });

    // --- 1. Pro Carving Skis with bindings, boots & ankle sockets ---
    const buildProCarvingSki = (sideX: number): SkiAssembly => {
      const skiRoot = new THREE.Group();
      skiRoot.position.set(sideX, 0, 0);
      this.root.add(skiRoot);

      const skiBody = new THREE.Group();
      skiBody.position.y = 0.016;
      skiRoot.add(skiBody);

      const halfProfile: [number, number][] = [
        [-0.84, 0.044],
        [-0.78, 0.051],
        [-0.55, 0.047],
        [-0.25, 0.039],
        [0.0, 0.037],
        [0.25, 0.040],
        [0.52, 0.050],
        [0.68, 0.059],
      ];
      const shape = new THREE.Shape();
      shape.moveTo(halfProfile[0][1], halfProfile[0][0]);
      for (let i = 1; i < halfProfile.length; i++) {
        shape.lineTo(halfProfile[i][1], halfProfile[i][0]);
      }
      shape.lineTo(0.058, 0.72);
      shape.lineTo(-0.058, 0.72);
      for (let i = halfProfile.length - 1; i >= 0; i--) {
        shape.lineTo(-halfProfile[i][1], halfProfile[i][0]);
      }
      shape.closePath();

      const bladeGeo = new THREE.ExtrudeGeometry(shape, {
        depth: 0.016,
        bevelEnabled: true,
        bevelThickness: 0.0025,
        bevelSize: 0.002,
        bevelSegments: 2,
      });
      bladeGeo.rotateX(Math.PI / 2);
      const blade = new THREE.Mesh(bladeGeo, skiTopMat);
      blade.position.y = 0.006;
      blade.castShadow = true;
      blade.receiveShadow = true;
      skiBody.add(blade);

      const base = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.006, 1.54), skiBaseMat);
      base.position.set(0, -0.012, -0.06);
      const edgeL = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.008, 1.56), steelEdgeMat);
      edgeL.position.set(0.041, -0.010, -0.06);
      const edgeR = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.008, 1.56), steelEdgeMat);
      edgeR.position.set(-0.041, -0.010, -0.06);
      const stripeW = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.004, 1.38), skiStripeMat);
      stripeW.position.set(0, 0.010, -0.04);
      const stripeG = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.005, 0.65), skiGoldMat);
      stripeG.position.set(0, 0.011, 0.34);
      skiBody.add(base, edgeL, edgeR, stripeW, stripeG);

      // Smooth restrained rocker tip (~2.6cm rise over final 18cm)
      const tipTip = new THREE.Group();
      tipTip.position.set(0, 0.002, 0.70);
      const tipSeg1 = new THREE.Mesh(new THREE.BoxGeometry(0.114, 0.012, 0.11), skiTopMat);
      tipSeg1.position.set(0, 0.006, 0.052);
      tipSeg1.rotation.x = -0.13;
      tipSeg1.castShadow = true;
      const tipSeg2 = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.011, 14), skiTopMat);
      tipSeg2.position.set(0, 0.024, 0.135);
      tipSeg2.rotation.x = -0.26;
      tipSeg2.scale.set(1, 1, 0.85);
      const tipCap = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.013, 0.022), bindMat);
      tipCap.position.set(0, 0.033, 0.172);
      tipCap.rotation.x = -0.28;
      tipTip.add(tipSeg1, tipSeg2, tipCap);
      skiBody.add(tipTip);

      // Tail micro-upturn
      const tailSeg = new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.012, 0.1), skiTopMat);
      tailSeg.position.set(0, 0.009, -0.87);
      tailSeg.rotation.x = 0.14;
      skiBody.add(tailSeg);

      // Detailed alpine binding
      const bindPlate = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.018, 0.44), bindMat);
      bindPlate.position.set(0, 0.018, -0.02);
      const toePiece = new THREE.Mesh(new THREE.BoxGeometry(0.074, 0.052, 0.095), bindMat);
      toePiece.position.set(0, 0.044, 0.15);
      const toeWing = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.024, 0.04), skiGoldMat);
      toeWing.position.set(0, 0.042, 0.13);
      const heelTower = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.068, 0.11), bindMat);
      heelTower.position.set(0, 0.052, -0.175);
      const brakeL = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.04, 0.09), steelEdgeMat);
      brakeL.position.set(0.045, 0.042, -0.11);
      brakeL.rotation.x = 0.3;
      const brakeR = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.04, 0.09), steelEdgeMat);
      brakeR.position.set(-0.045, 0.042, -0.11);
      brakeR.rotation.x = 0.3;
      skiBody.add(bindPlate, toePiece, toeWing, heelTower, brakeL, brakeR);

      // Hard alpine ski boot with 4 buckles anchored on top of binding
      const bootAnchor = new THREE.Group();
      bootAnchor.position.set(0, 0.036, -0.01);
      const sole = new THREE.Mesh(new THREE.BoxGeometry(0.096, 0.032, 0.295), bootCuffMat);
      sole.position.set(0, 0.016, 0);
      const lowerShell = new THREE.Mesh(new THREE.BoxGeometry(0.104, 0.092, 0.265), bootShellMat);
      lowerShell.position.set(0, 0.076, 0.01);
      lowerShell.castShadow = true;
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.056, 0.19, 12), bootCuffMat);
      cuff.position.set(0, 0.185, -0.022);
      cuff.rotation.x = 0.18;
      cuff.castShadow = true;
      for (const bz of [-0.04, 0.03, 0.085]) {
        const bk = new THREE.Mesh(new THREE.BoxGeometry(0.112, 0.014, 0.018), buckleMat);
        bk.position.set(0, bz < 0 ? 0.17 : 0.092, bz);
        bootAnchor.add(bk);
      }
      bootAnchor.add(sole, lowerShell, cuff);
      skiBody.add(bootAnchor);

      // Ankle socket sits inside boot cuff top — IK shin ends strictly here!
      const ankleSocket = new THREE.Object3D();
      ankleSocket.position.set(0, 0.21, -0.018);
      bootAnchor.add(ankleSocket);

      return { skiRoot, skiBody, tipTip, ankleSocket };
    };

    this.leftSki = buildProCarvingSki(SKI_HALF_STANCE);
    this.rightSki = buildProCarvingSki(-SKI_HALF_STANCE);

    // --- 2. Root-Space IK Limb Meshes (Thigh + Knee Sphere + Shin + Snow Gaiter) ---
    // Aligned along local +Y of unit length 1, scaled by exact bone length in update()
    const buildLimbMeshes = (sideSign: 1 | -1): LimbMeshes => {
      const thighBone = new THREE.Group();
      // Slightly sculpted muscular taper: broader near hip (+Y=0 is hip, +Y=1 is knee -> use flipped Y or 0->1!)
      // Let's orient bone +Y from origin (hip) toward target (knee): so y=0 is HIP, y=THIGH_LEN is KNEE.
      const hipCap = new THREE.Mesh(new THREE.SphereGeometry(0.098, 12, 10), pantsMat);
      hipCap.castShadow = true;
      const thighMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(0.074, 0.102, THIGH_LEN, 12),
        pantsMat
      );
      thighMesh.position.y = THIGH_LEN * 0.5;
      thighMesh.castShadow = true;
      // Outer orange taped seam stripe along leg outer side (+X for left leg, -X for right leg)
      const thighStripe = new THREE.Mesh(
        new THREE.BoxGeometry(0.015, THIGH_LEN * 0.84, 0.036),
        accentOrange
      );
      thighStripe.position.set(sideSign * 0.088, THIGH_LEN * 0.5, 0.0);
      thighBone.add(hipCap, thighMesh, thighStripe);
      this.root.add(thighBone);

      // Smooth articulated knee joint & padded knee guard
      const kneeJoint = new THREE.Mesh(new THREE.SphereGeometry(0.076, 12, 10), kneePadMat);
      kneeJoint.castShadow = true;
      this.root.add(kneeJoint);

      // Shin bone: y=0 is KNEE, y=SHIN_LEN is ANKLE
      const shinBone = new THREE.Group();
      const shinMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(0.068, 0.076, SHIN_LEN, 12),
        pantsMat
      );
      shinMesh.position.y = SHIN_LEN * 0.5;
      shinMesh.castShadow = true;
      const shinStripe = new THREE.Mesh(
        new THREE.BoxGeometry(0.013, SHIN_LEN * 0.72, 0.030),
        accentOrange
      );
      shinStripe.position.set(sideSign * 0.072, SHIN_LEN * 0.38, 0);
      // Snow gaiter flare cuff overlapping the top of the ski boot cuff seamlessly!
      const gaiter = new THREE.Mesh(
        new THREE.CylinderGeometry(0.084, 0.070, 0.13, 12),
        gaiterMat
      );
      gaiter.position.y = SHIN_LEN - 0.025;
      gaiter.castShadow = true;
      // Abrasion-resistant scuff guard on inner ankle
      const scuff = new THREE.Mesh(
        new THREE.BoxGeometry(0.016, 0.12, 0.075),
        kneePadMat
      );
      scuff.position.set(-sideSign * 0.068, SHIN_LEN - 0.04, 0);
      shinBone.add(shinMesh, shinStripe, gaiter, scuff);
      this.root.add(shinBone);

      return { thighBone, kneeJoint, shinBone };
    };

    this.leftLimb = buildLimbMeshes(1);
    this.rightLimb = buildLimbMeshes(-1);

    // --- 3. Sculpted Pelvis & Rounded Ski-Pants Hips ---
    this.root.add(this.pelvisPivot);

    const pelvisCore = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.115, 0.14, 8, 14),
      pantsMat
    );
    pelvisCore.rotation.z = Math.PI / 2;
    pelvisCore.scale.set(1.0, 1.0, 0.96);
    pelvisCore.position.set(0, -0.02, -0.015);
    pelvisCore.castShadow = true;

    const hipOrbL = new THREE.Mesh(new THREE.SphereGeometry(0.105, 12, 10), pantsMat);
    hipOrbL.position.set(0.095, -0.03, 0);
    hipOrbL.castShadow = true;
    const hipOrbR = new THREE.Mesh(new THREE.SphereGeometry(0.105, 12, 10), pantsMat);
    hipOrbR.position.set(-0.095, -0.03, 0);
    hipOrbR.castShadow = true;

    // Sport belt & waist hem skirt
    const belt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.168, 0.172, 0.042, 16),
      accentOrange
    );
    belt.scale.set(1.12, 1, 0.78);
    belt.position.set(0, 0.055, -0.005);

    this.pelvisPivot.add(pelvisCore, hipOrbL, hipOrbR, belt);

    // Exact hip sockets inside rounded hips
    this.leftHipSocket.position.set(0.098, -0.035, 0);
    this.rightHipSocket.position.set(-0.098, -0.035, 0);
    this.pelvisPivot.add(this.leftHipSocket, this.rightHipSocket);

    // --- 4. Two-Stage Spine (Waist -> Chest) for graceful C-shape carving angulation ---
    this.waistPivot.position.set(0, 0.06, 0);
    this.pelvisPivot.add(this.waistPivot);

    // Flared snow-jacket hem overlapping the ski pants belt smoothly
    const jacketHem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.172, 0.194, 0.15, 16),
      jacketNavy
    );
    jacketHem.scale.set(1.14, 1, 0.78);
    jacketHem.position.set(0, 0.04, 0);
    jacketHem.castShadow = true;
    this.waistPivot.add(jacketHem);

    this.chestPivot.position.set(0, 0.12, 0);
    this.waistPivot.add(this.chestPivot);

    // Athletic tapered shell jacket torso
    const torsoCore = new THREE.Mesh(
      new THREE.CylinderGeometry(0.205, 0.168, 0.36, 16),
      jacketBlue
    );
    torsoCore.scale.set(1.14, 1, 0.74);
    torsoCore.position.set(0, 0.18, 0.01);
    torsoCore.castShadow = true;

    const shoulderYoke = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.115, 0.30, 8, 14),
      jacketWhite
    );
    shoulderYoke.rotation.z = Math.PI / 2;
    shoulderYoke.scale.set(0.95, 1.0, 1.06);
    shoulderYoke.position.set(0, 0.36, 0.01);
    shoulderYoke.castShadow = true;

    // Front waterproof zipper placket & chest pocket trim
    const zipper = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.44, 0.016), accentOrange);
    zipper.position.set(0, 0.18, 0.16);
    const chestBand = new THREE.Mesh(
      new THREE.CylinderGeometry(0.208, 0.196, 0.055, 16),
      accentOrange
    );
    chestBand.scale.set(1.14, 1, 0.75);
    chestBand.position.set(0, 0.25, 0.01);

    // High fleece collar & sculpted folded storm hood on upper back
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.132, 0.09, 14), jacketNavy);
    collar.position.set(0, 0.45, 0.015);
    const hood = new THREE.Mesh(
      new THREE.SphereGeometry(0.115, 12, 10),
      jacketNavy
    );
    hood.scale.set(1.18, 0.72, 0.92);
    hood.position.set(0, 0.42, -0.105);
    hood.castShadow = true;

    // Form-fitting curved race bib (replaces clunky black backpack!)
    const bibTex = this.createBibTexture();
    const bibGeo = new THREE.CylinderGeometry(0.196, 0.182, 0.28, 14, 1, true, Math.PI * 0.72, Math.PI * 0.56);
    bibGeo.scale(1.15, 1, 0.80);
    const bib = new THREE.Mesh(
      bibGeo,
      new THREE.MeshStandardMaterial({ map: bibTex, roughness: 0.62, side: THREE.DoubleSide })
    );
    bib.position.set(0, 0.19, 0.008);

    this.chestPivot.add(torsoCore, shoulderYoke, zipper, chestBand, collar, hood, bib);

    // --- 5. Continuous Articulated Scarf Ribbons (Parent-Child Chain, zero floating bricks!) ---
    const buildScarfChain = (offsetX: number, targetArr: THREE.Group[]) => {
      let parent: THREE.Object3D = this.chestPivot;
      const segLen = 0.135;
      for (let i = 0; i < 4; i++) {
        const pivot = new THREE.Group();
        if (i === 0) {
          pivot.position.set(offsetX, 0.45, -0.11);
        } else {
          pivot.position.set(0, 0, -segLen);
        }
        const width = 0.056 - i * 0.006;
        const seg = new THREE.Mesh(
          new THREE.BoxGeometry(width, 0.014, segLen + 0.012),
          scarfMat
        );
        seg.position.set(0, 0, -segLen * 0.5);
        seg.castShadow = true;
        pivot.add(seg);
        parent.add(pivot);
        targetArr.push(pivot);
        parent = pivot;
      }
    };
    buildScarfChain(0.052, this.scarfChainL);
    buildScarfChain(-0.052, this.scarfChainR);

    // --- 6. Sculpted Helmet, Ear Pads, Balaclava & Panoramic Mirror Goggles ---
    this.headPivot.position.set(0, 0.50, 0.02);
    this.chestPivot.add(this.headPivot);

    // Balaclava / lower face cover filling chin area smoothly
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.116, 14, 12), balaclavaMat);
    face.scale.set(0.92, 1.0, 0.96);
    face.position.set(0, 0.075, 0.025);

    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.146, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.62),
      helmetMat
    );
    helmet.scale.set(0.96, 1.04, 1.10);
    helmet.position.set(0, 0.095, 0);
    helmet.castShadow = true;

    const helmetStripe = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.028, 0.27), accentOrange);
    helmetStripe.position.set(0, 0.232, -0.015);
    // Soft ear pads
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.048, 10, 8), strapMat);
      ear.scale.set(0.55, 1.1, 1.0);
      ear.position.set(side * 0.125, 0.065, -0.005);
      this.headPivot.add(ear);
    }
    // Spherical mirror goggles + frame + rear strap clip
    const goggleFrame = new THREE.Mesh(
      new THREE.SphereGeometry(0.124, 16, 10, -1.0, 2.0, 1.0, 0.92),
      strapMat
    );
    goggleFrame.position.set(0, 0.105, 0.052);
    const visor = new THREE.Mesh(
      new THREE.SphereGeometry(0.128, 16, 10, -0.92, 1.84, 1.06, 0.80),
      goggleLensMat
    );
    visor.position.set(0, 0.106, 0.056);
    const strap = new THREE.Mesh(new THREE.TorusGeometry(0.138, 0.016, 6, 22), strapMat);
    strap.rotation.x = Math.PI / 2;
    strap.scale.set(0.98, 1.10, 1);
    strap.position.set(0, 0.108, -0.005);
    const clip = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.042, 0.022), accentOrange);
    clip.position.set(0, 0.108, -0.155);

    this.headPivot.add(face, helmet, helmetStripe, goggleFrame, visor, strap, clip);

    // --- 7. Articulated Arms, Gauntlet Gloves & Carbon Ski Poles ---
    const buildArm = (
      shoulderPivot: THREE.Group,
      forePivot: THREE.Group,
      polePivot: THREE.Group,
      side: 1 | -1
    ) => {
      shoulderPivot.position.set(side * 0.255, 0.355, 0.01);
      const shoulderBall = new THREE.Mesh(new THREE.SphereGeometry(0.072, 12, 10), jacketWhite);
      shoulderBall.castShadow = true;
      const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.054, 0.19, 6, 10), jacketBlue);
      upper.position.set(0, -0.14, 0);
      upper.castShadow = true;
      shoulderPivot.add(shoulderBall, upper);

      forePivot.position.set(0, -0.27, 0);
      const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.050, 10, 8), jacketNavy);
      const fore = new THREE.Mesh(new THREE.CapsuleGeometry(0.044, 0.15, 6, 10), jacketWhite);
      fore.position.set(0, -0.115, 0);
      fore.castShadow = true;
      const gauntlet = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.045, 0.075, 10), strapMat);
      gauntlet.position.set(0, -0.215, 0);
      const glove = new THREE.Mesh(new THREE.SphereGeometry(0.052, 10, 8), gloveMat);
      glove.scale.set(0.95, 1.05, 1.15);
      glove.position.set(0, -0.265, 0.01);
      forePivot.add(elbow, fore, gauntlet, glove);

      // Tapered carbon ski pole swept sleekly back-down
      polePivot.position.set(0, -0.265, 0.01);
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.015, 0.13, 8), strapMat);
      grip.rotation.x = Math.PI * 0.5;
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.0065, 1.24, 8), poleMat);
      shaft.position.set(0, -0.02, -0.60);
      shaft.rotation.x = Math.PI * 0.48;
      const basket = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.036, 0.012, 10), accentOrange);
      basket.position.set(0, -0.06, -1.14);
      basket.rotation.x = Math.PI * 0.48;
      polePivot.add(grip, shaft, basket);

      forePivot.add(polePivot);
      shoulderPivot.add(forePivot);
      this.chestPivot.add(shoulderPivot);
    };

    buildArm(this.leftArmPivot, this.leftForePivot, this.leftPolePivot, 1);
    buildArm(this.rightArmPivot, this.rightForePivot, this.rightPolePivot, -1);
  }

  private createBibTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 192;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 256, 192);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 0, 256, 44);
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(0, 166, 256, 26);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 24px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('万龙 WANLONG', 128, 31);
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 94px -apple-system, sans-serif';
    ctx.fillText('07', 128, 134);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /** Align a bone group (whose geometry runs from y=0 to y=len) strictly from `start` to `end` in root-local space. */
  private alignBone(bone: THREE.Group, start: THREE.Vector3, end: THREE.Vector3, poleHint: THREE.Vector3): void {
    this.tmpDir.subVectors(end, start).normalize();
    // Forward hint orthogonalized against bone axis so knee pads & orange seams never twist weirdly
    this.tmpFwd.copy(poleHint).addScaledVector(this.tmpDir, -poleHint.dot(this.tmpDir));
    if (this.tmpFwd.lengthSq() < 1e-6) {
      this.tmpFwd.set(0, 0, 1).addScaledVector(this.tmpDir, -this.tmpDir.z);
    }
    this.tmpFwd.normalize();
    // Right-handed basis: X = Y x Z
    this.tmpSide.crossVectors(this.tmpDir, this.tmpFwd).normalize();
    this.tmpFwd.crossVectors(this.tmpSide, this.tmpDir).normalize();

    this.tmpMat.makeBasis(this.tmpSide, this.tmpDir, this.tmpFwd);
    bone.position.copy(start);
    bone.quaternion.setFromRotationMatrix(this.tmpMat);
  }

  update(state: SkierState, query: TerrainDataQuery, dt: number): void {
    this.animTime += dt;

    if (this.prevAirborne && !state.isAirborne) {
      this.landingComp = 0.22;
    }
    this.prevAirborne = state.isAirborne;
    this.landingComp = Math.max(0, this.landingComp - dt * 1.45);

    // 1. Place root at skier center, yaw around +Y, pitch around +X (+pitch lowers +Z tip!)
    this.root.position.set(state.x, state.y, state.z);
    this.root.rotation.order = 'YXZ';
    this.root.rotation.y = state.skiYaw;
    this.root.rotation.x = state.pitch;
    this.root.rotation.z = 0;

    const fwdX = Math.sin(state.skiYaw);
    const fwdZ = Math.cos(state.skiYaw);
    const leftX = Math.cos(state.skiYaw);
    const leftZ = -Math.sin(state.skiYaw);

    // Subtle inside-ski natural lead (right turn -> right ski leads forward slightly)
    const leadAmount = (state.edgeAngle / 1.15) * 0.095;
    const leadL = Math.max(-0.085, -leadAmount);
    const leadR = Math.max(-0.085, leadAmount);

    // Dynamic narrow clamped-knee mogul stance (26.4cm carving -> 16.8cm mogul zipper!)
    const halfStance = THREE.MathUtils.lerp(
      SKI_HALF_STANCE,
      MOGUL_HALF_STANCE,
      state.mogulStanceProgress
    );

    // 2. Five-point convex-hull exact snow support (zero crest clipping, natural tip/tail bridge!)
    // Sample heights AND account for the +0.03m ribbon mesh visual offset so tips never dip into the rising dome!
    const sampleSkiPose = (sideOffset: number, lead: number) => {
      const cx = state.x + leftX * sideOffset + fwdX * lead;
      const cz = state.z + leftZ * sideOffset + fwdZ * lead;
      if (state.isAirborne) {
        return { relY: 0, dPitch: 0.08 };
      }
      const meshLift = state.surface === 'mogul' ? 0.048 : 0.01;
      const hs = SKI_SAMPLE_OFFSETS.map((off) =>
        query.sampleHeightWithMoguls(cx + fwdX * off, cz + fwdZ * off) + meshLift
      );
      const sup = solveConvexSkiSupport(hs, SKI_SAMPLE_OFFSETS);
      return {
        relY: THREE.MathUtils.clamp(sup.centerHeight - state.y, -0.34, 0.48),
        dPitch: THREE.MathUtils.clamp(sup.pitch - state.pitch, -0.46, 0.46),
      };
    };

    const poseL = sampleSkiPose(halfStance, leadL);
    const poseR = sampleSkiPose(-halfStance, leadR);
    const skiEdgeRoll = state.isAirborne ? 0 : state.edgeAngle * 0.96;

    const chatter =
      !state.isAirborne && state.speedKmh > 38
        ? Math.sin(this.animTime * 42) * Math.min(0.032, (state.speedKmh - 38) * 0.0006)
        : 0;

    this.leftSki.skiRoot.position.set(halfStance, poseL.relY, leadL);
    this.leftSki.skiRoot.rotation.set(poseL.dPitch, 0, skiEdgeRoll);
    this.leftSki.tipTip.rotation.x = -chatter;

    this.rightSki.skiRoot.position.set(-halfStance, poseR.relY, leadR);
    this.rightSki.skiRoot.rotation.set(poseR.dPitch, 0, skiEdgeRoll);
    this.rightSki.tipTip.rotation.x = -chatter * 0.9;

    // 3. Extract exact ankle positions in root-local space (zero world-matrix staleness!)
    this.root.updateMatrixWorld(true);
    this.leftSki.ankleSocket.getWorldPosition(this.tmpAnkleL);
    this.rightSki.ankleSocket.getWorldPosition(this.tmpAnkleR);
    this.root.worldToLocal(this.tmpAnkleL);
    this.root.worldToLocal(this.tmpAnkleR);

    // 4. Independent-suspension quiet upper-body pelvis positioning!
    // Over mogul crests (state.y > pelvisWorldY), ankles rise right up under the quiet pelvis (deep piston tuck).
    // In troughs (state.y < pelvisWorldY), ankles drop down so IK legs extend smoothly into the trough!
    const baseFlex = THREE.MathUtils.clamp(
      state.kneeFlex + this.landingComp - state.unweightPulse * 0.20 + (state.isTucking ? 0.30 : 0),
      0.08,
      1.0
    );
    const incline = state.isAirborne ? 0 : state.edgeAngle * (0.65 - state.mogulStanceProgress * 0.16);
    const suspDelta = state.isAirborne
      ? 0
      : THREE.MathUtils.clamp((state.pelvisWorldY - state.y) * state.mogulStanceProgress, -0.22, 0.20);
    const legSpan = THREE.MathUtils.clamp(0.69 - baseFlex * 0.19 + suspDelta, 0.36, 0.76);

    const midAnkleX = 0.5 * (this.tmpAnkleL.x + this.tmpAnkleR.x);
    const midAnkleY = 0.5 * (this.tmpAnkleL.y + this.tmpAnkleR.y);
    const midAnkleZ = 0.5 * (this.tmpAnkleL.z + this.tmpAnkleR.z);

    // Rz(+incline) maps +Y -> (-sin(incline), cos(incline), 0)
    this.pelvisPivot.position.set(
      midAnkleX - Math.sin(incline) * legSpan,
      midAnkleY + Math.cos(incline) * legSpan,
      midAnkleZ - 0.04 - baseFlex * 0.045
    );
    this.pelvisPivot.rotation.order = 'YXZ';
    const mogulSepBoost = state.mogulStanceProgress * 0.25;
    this.pelvisPivot.rotation.set(0, state.upperBodyYawOffset * (0.32 + mogulSepBoost * 0.3), incline);

    // Enforce strict two-bone reach constraint so neither leg ever hyperextends or disconnects!
    for (let iter = 0; iter < 2; iter++) {
      this.pelvisPivot.updateMatrixWorld(true);
      this.leftHipSocket.getWorldPosition(this.tmpHipL);
      this.rightHipSocket.getWorldPosition(this.tmpHipR);
      this.root.worldToLocal(this.tmpHipL);
      this.root.worldToLocal(this.tmpHipR);

      for (const [hip, ankle] of [
        [this.tmpHipL, this.tmpAnkleL],
        [this.tmpHipR, this.tmpAnkleR],
      ] as [THREE.Vector3, THREE.Vector3][]) {
        const d = hip.distanceTo(ankle);
        if (d > MAX_LEG_REACH) {
          const pull = d - MAX_LEG_REACH;
          this.tmpDir.subVectors(ankle, hip).normalize();
          this.pelvisPivot.position.addScaledVector(this.tmpDir, pull);
        }
      }
    }

    // Re-read final clamped hip sockets in root-local space
    this.pelvisPivot.updateMatrixWorld(true);
    this.leftHipSocket.getWorldPosition(this.tmpHipL);
    this.rightHipSocket.getWorldPosition(this.tmpHipR);
    this.root.worldToLocal(this.tmpHipL);
    this.root.worldToLocal(this.tmpHipR);

    // 5. Solve exact 2-bone IK knee joints & lock thigh/shin bones strictly socket-to-socket!
    const kneeTuckIn = 1 - state.mogulStanceProgress * 0.35;
    this.tmpPoleDir.set(-Math.sin(skiEdgeRoll) * 0.55 * kneeTuckIn, 0.18, 1.0).normalize();
    const kneeL = solveTwoBoneIK(this.tmpHipL, this.tmpAnkleL, this.tmpPoleDir, THIGH_LEN, SHIN_LEN);
    const kneeR = solveTwoBoneIK(this.tmpHipR, this.tmpAnkleR, this.tmpPoleDir, THIGH_LEN, SHIN_LEN);

    const hintForward = new THREE.Vector3(-Math.sin(skiEdgeRoll) * 0.45 * kneeTuckIn, 0.12, 1.0).normalize();

    this.alignBone(this.leftLimb.thighBone, this.tmpHipL, kneeL, hintForward);
    this.leftLimb.kneeJoint.position.copy(kneeL);
    this.alignBone(this.leftLimb.shinBone, kneeL, this.tmpAnkleL, hintForward);

    this.alignBone(this.rightLimb.thighBone, this.tmpHipR, kneeR, hintForward);
    this.rightLimb.kneeJoint.position.copy(kneeR);
    this.alignBone(this.rightLimb.shinBone, kneeR, this.tmpAnkleR, hintForward);

    // 6. Two-stage Waist + Chest C-shape counter-angulation & separation
    const totalAng = state.isAirborne ? 0 : -state.angulation * 0.44;
    const doublePoleLean =
      state.doublePolePhase > 0 ? Math.max(0, Math.sin(state.doublePolePhase)) * 0.36 : 0;
    const totalPitch = state.isTucking
      ? 0.90
      : state.isBraking
        ? 0.14
        : 0.20 + baseFlex * 0.25 + doublePoleLean;

    this.waistPivot.rotation.order = 'YXZ';
    this.waistPivot.rotation.set(totalPitch * 0.45, state.upperBodyYawOffset * 0.35, totalAng * 0.48);

    this.chestPivot.rotation.order = 'YXZ';
    this.chestPivot.rotation.set(totalPitch * 0.55, state.upperBodyYawOffset * 0.35, totalAng * 0.52);

    this.headPivot.rotation.y = THREE.MathUtils.clamp(
      -state.edgeAngle * 0.28 - state.upperBodyYawOffset * 0.32,
      -0.48,
      0.48
    );
    this.headPivot.rotation.x = state.isTucking ? -0.58 : -0.14;

    // 7. Arms & Poles (elevate inside arm slightly during extreme carves so poles stay crisp above snow)
    const plantAmp = state.polePlantTimer > 0 ? Math.sin((state.polePlantTimer / 0.28) * Math.PI) : 0;

    if (state.isTucking) {
      this.leftArmPivot.rotation.set(-0.68, 0.08, 0.16);
      this.leftForePivot.rotation.set(-1.32, 0, 0);
      this.leftPolePivot.rotation.set(0.30, 0, 0);
      this.rightArmPivot.rotation.set(-0.68, -0.08, -0.16);
      this.rightForePivot.rotation.set(-1.32, 0, 0);
      this.rightPolePivot.rotation.set(0.30, 0, 0);
    } else if (state.doublePolePhase > 0) {
      const p = Math.sin(state.doublePolePhase);
      this.leftArmPivot.rotation.set(-0.92 + p * 0.90, 0, 0.22);
      this.leftForePivot.rotation.set(-0.88 + Math.max(0, p) * 0.36, 0, 0);
      this.leftPolePivot.rotation.set(0.24 - p * 0.34, 0, 0);
      this.rightArmPivot.rotation.set(-0.92 + p * 0.90, 0, -0.22);
      this.rightForePivot.rotation.set(-0.88 + Math.max(0, p) * 0.36, 0, 0);
      this.rightPolePivot.rotation.set(0.24 - p * 0.34, 0, 0);
    } else {
      const plantR = state.polePlantSide === 1 ? plantAmp : 0;
      const plantL = state.polePlantSide === -1 ? plantAmp : 0;
      const liftR = state.edgeAngle > 0.3 ? (state.edgeAngle - 0.3) * 0.38 : 0;
      const liftL = state.edgeAngle < -0.3 ? (-state.edgeAngle - 0.3) * 0.38 : 0;
      const carvDropL = state.edgeAngle > 0 ? Math.min(0.18, state.edgeAngle * 0.16) : 0;
      const carvDropR = state.edgeAngle < 0 ? Math.min(0.18, -state.edgeAngle * 0.16) : 0;

      this.leftArmPivot.rotation.set(-0.46 - plantL * 0.56 - liftL + carvDropL, 0.12, 0.32 + liftL * 0.35 + plantL * 0.08);
      this.leftForePivot.rotation.set(-1.05 + plantL * 0.35, 0, 0);
      this.leftPolePivot.rotation.set(0.28 - plantL * 0.52, 0, 0);

      this.rightArmPivot.rotation.set(-0.46 - plantR * 0.56 - liftR + carvDropR, -0.12, -0.32 - liftR * 0.35 - plantR * 0.08);
      this.rightForePivot.rotation.set(-1.05 + plantR * 0.35, 0, 0);
      this.rightPolePivot.rotation.set(0.28 - plantR * 0.52, 0, 0);
    }

    // 8. Continuous parent-child scarf ribbons fluttering in the wind
    const windAmp = THREE.MathUtils.clamp(state.speedKmh / 42, 0.16, 1.35);
    const freq = 9.5 + state.speed * 0.65;
    for (let i = 0; i < this.scarfChainL.length; i++) {
      const ph = this.animTime * freq - i * 0.85;
      const pitchW = Math.sin(ph) * 0.18 * windAmp * (i === 0 ? 0.5 : 1);
      const yawW = Math.cos(ph * 0.85) * 0.14 * windAmp + THREE.MathUtils.clamp(state.yawRate * 0.08, -0.22, 0.22);
      this.scarfChainL[i].rotation.set(i === 0 ? -0.14 + pitchW : pitchW, yawW, 0);
      this.scarfChainR[i].rotation.set(i === 0 ? -0.16 - pitchW * 0.85 : -pitchW * 0.85, yawW * 0.9, 0);
    }
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }
}
