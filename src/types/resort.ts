export type Difficulty = 'easy' | 'intermediate' | 'advanced' | 'expert';
export type ResortZone = 'east' | 'center' | 'west';
export type TerrainSurface = 'groomed' | 'mogul' | 'tree' | 'offpiste';
export type TechniqueMode = 'carve' | 'skid';
export type TurnShapeMode = 'short' | 'medium' | 'long';
export type CameraMode = 'chase' | 'carve' | 'fpv';

export interface ResortBounds {
  nx: number;
  nz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  elevOffset: number;
  minElevM: number;
  maxElevM: number;
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

export interface TrailData {
  id: number;
  name: string;
  en: string;
  difficulty: Difficulty;
  zone: ResortZone;
  lengthM: number;
  worldLengthM: number;
  width: number;
  avgSlopeDeg: number;
  maxSlopeDeg: number;
  startElevM: number;
  endElevM: number;
  recommendedTech: string;
  hasMoguls: boolean;
  hasTreeAccess: boolean;
  description: string;
  points: [number, number, number][];
}

export interface LiftData {
  id: string;
  name: string;
  type: 'gondola' | 'chair_lift' | 'magic_carpet';
  occupancy: number;
  base: [number, number, number];
  top: [number, number, number];
  lengthM: number;       // True 3D inclined cable length in meters
  horizLengthM?: number; // 2D horizontal projection length
  dropM: number;
  speedMps: number;      // Real 1:1 physical line speed (e.g. 6.0 m/s gondola, 5.0 m/s HS chair, 0.7 m/s magic carpet)
  points: [number, number, number][]; // Full multi-vertex 3D cable path base -> top
  pylons: [number, number, number][]; // Exact real-world OSM pylon [x, groundY, z] positions
}

export type BuildingArchetype =
  | 'julongdian_complex'
  | 'ski_storage'
  | 'shuanglong_hotel'
  | 'shenglong_apartments'
  | 'hotel_wing'
  | 'summit_restaurant'
  | 'reading_space'
  | 'service_station'
  | 'mountain_hut';

export interface BuildingFootprintData {
  id: string;
  osmWayId: number;
  name: string;
  subtitle?: string;
  archetype: BuildingArchetype;
  stories: number;
  wallHeightM: number;
  roofHeightM: number;
  yaw: number;                  // Principal long-edge azimuth in world (x,z): atan2(dx, dz)
  center: [number, number, number]; // [cx, baseTerrainY, cz]
  plazaFloorY?: number;         // Explicit slope-side ski-in/ski-out floor Y (for julongdian_complex)
  footprint: [number, number][]; // Closed CCW 2D polygon vertices [[x, z], ...] (without repeating last==first)
}

export interface MogulZoneData {
  id: string;
  name: string;
  trailId: number;
  description: string;
  width: number;
  amplitude: number;
  wavelengthU: number;
  wavelengthV: number;
  points: [number, number, number][];
}

export interface TreeZoneData {
  id: string;
  name: string;
  difficulty: Difficulty;
  description: string;
  width: number;
  treeSpacing: number;
  entry: [number, number, number];
  centerline: [number, number, number][];
  polygon: [number, number][];
}

export interface LandmarkData {
  id: string;
  name: string;
  type: 'summit_hut' | 'lodge' | 'base_lodge' | 'hotel' | 'station' | 'viewpoint';
  pos: [number, number, number];
  elevM: number;
}

export interface ResortData {
  name: string;
  region: string;
  bounds: ResortBounds;
  summitSpawn: [number, number, number];
  trails: TrailData[];
  lifts: LiftData[];
  mogulZones: MogulZoneData[];
  treeZones: TreeZoneData[];
  landmarks: LandmarkData[];
  buildings: BuildingFootprintData[];
}

export interface TerrainSample {
  height: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  slopeDeg: number;
  fallLineX: number;
  fallLineZ: number;
  surface: TerrainSurface;
  trail: TrailData | null;
  trailDist: number;
  mogulZone: MogulZoneData | null;
  mogulHeight: number;
  mogulCrestFactor: number; // +1 at bump crest, -1 at trough
  treeZone: TreeZoneData | null;
}

export interface SkiInput {
  steer: number;      // -1 (left) .. +1 (right)
  tuck: boolean;      // W: forward push / tuck
  brake: boolean;     // S: push-off / snowplow-skid brake / hockey stop
  absorb: boolean;    // Space: knee flexion absorption (moguls) / jump if flat
  techniqueMode: TechniqueMode;
  turnShapeMode: TurnShapeMode;
}

export interface SkierState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  speed: number;            // m/s
  speedKmh: number;
  skiYaw: number;           // rad, 0 = +Z, + = turning left (CCW around +Y)
  velYaw: number;           // rad
  edgeAngle: number;        // rad (-max..+max, + = right edge/turning left? Let's keep sign matching steer!)
  edgeAngleDeg: number;
  slipAngleDeg: number;     // signed angle between ski heading and velocity vector
  absSlipDeg: number;
  gForce: number;
  kneeFlex: number;         // 0 (extended) .. 1 (deep flexion/absorption)
  upperBodyYawOffset: number; // separation angle between torso and skis
  angulation: number;       // hip counter-angulation factor (-1..1)
  stability: number;        // 0..100
  isAirborne: boolean;
  isBraking: boolean;
  polePlantSide: -1 | 0 | 1;
  polePlantTimer: number;
  pitch: number;            // terrain pitch along skis (+ = tip lower than tail, matching Rx(+pitch))
  rollLeft: number;         // left ski roll
  rollRight: number;
  yawRate: number;          // rad/s real turning rate for dynamic scarf/lean
  doublePolePhase: number;  // 0..2pi phase during low-speed W double-pole push
  isTucking: boolean;       // high-speed W aerodynamic tuck
  unweightPulse: number;    // 0..1 edge-transition extension/unweighting pulse
  pelvisWorldY: number;     // spring-damped quiet upper-body elevation for piston mogul absorption
  mogulStanceProgress: number; // 0..1 smooth transition to narrow clamped-knee mogul stance
  crestPivotActive: boolean;   // true when balancing atop a bump crest (fast zero-resistance pivot)
  surface: TerrainSurface;
  slopeDeg: number;
  elevM: number;
  trail: TrailData | null;
  mogulZone: MogulZoneData | null;
  treeZone: TreeZoneData | null;
  collisionCooldown: number;
  distanceM: number;
  verticalM: number;
  runTimeSec: number;
  hitFlash: number;
  carvingPurity: number;    // 0..100 (100 = pure rail carve)
  turnRadiusEst: number;    // instantaneous est radius m
}

export interface CompletedTurn {
  timestamp: number;
  technique: TechniqueMode;
  shape: TurnShapeMode;
  terrain: TerrainSurface;
  radiusM: number;
  peakEdgeDeg: number;
  avgSlipDeg: number;
  carvingPurity: number;
  durationSec: number;
  arcLengthM: number;
  score: number;
  grade: 'S' | 'A' | 'B' | 'C';
  comment: string;
  trailName: string;
  zoneLabel: string;
}

export interface ProgressStats {
  visitedTrails: Set<number>;
  visitedTreeZones: Set<string>;
  visitedMogulZones: Set<string>;
  comboBadges: Set<string>; // e.g. "carve:long", "skid:short"
  terrainBadges: Set<TerrainSurface>;
  totalTurns: number;
  bestScore: number;
  topSpeedKmh: number;
  totalScore: number;
}
