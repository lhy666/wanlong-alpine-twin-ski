import type {
  CompletedTurn,
  SkierState,
  TechniqueMode,
  TerrainSurface,
  TurnShapeMode,
} from '../types/resort';

/**
 * Monitors edge transitions to evaluate every completed twin-ski turn.
 * Automatically classifies actual technique (卡宾 carve vs 搓雪 skid) and
 * turn shape (小弯 short / 中弯 medium / 大弯 long) from real trajectory radius,
 * slip angle, edge angle, and terrain surface.
 */
export class TurnAnalyzer {
  private activeSign: -1 | 0 | 1 = 0;
  private duration = 0;
  private arcLen = 0;
  private yawAccum = 0;
  private prevVelYaw = 0;
  private peakEdgeDeg = 0;
  private slipSum = 0;
  private puritySum = 0;
  private samples = 0;
  private absorbHits = 0;
  private terrainCounts: Record<TerrainSurface, number> = {
    groomed: 0,
    mogul: 0,
    tree: 0,
    offpiste: 0,
  };
  private lastTrailName = '红花梁山顶';
  private lastZoneLabel = '道内压雪';

  private resetAccum(sign: -1 | 0 | 1, state: SkierState): void {
    this.activeSign = sign;
    this.duration = 0;
    this.arcLen = 0;
    this.yawAccum = 0;
    this.prevVelYaw = state.velYaw;
    this.peakEdgeDeg = state.edgeAngleDeg;
    this.slipSum = 0;
    this.puritySum = 0;
    this.samples = 0;
    this.absorbHits = 0;
    this.terrainCounts = { groomed: 0, mogul: 0, tree: 0, offpiste: 0 };
  }

  reset(): void {
    this.activeSign = 0;
    this.duration = 0;
    this.samples = 0;
  }

  update(dt: number, state: SkierState, absorbing: boolean): CompletedTurn | null {
    if (state.speed < 2.2) {
      return null;
    }

    const edgeSign: -1 | 0 | 1 =
      Math.abs(state.edgeAngle) > 0.14 ? (state.edgeAngle > 0 ? 1 : -1) : 0;

    if (this.activeSign === 0) {
      if (edgeSign !== 0) {
        this.resetAccum(edgeSign, state);
      }
      return null;
    }

    // Track current turn
    let dyaw = state.velYaw - this.prevVelYaw;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    this.prevVelYaw = state.velYaw;

    this.duration += dt;
    this.arcLen += state.speed * dt;
    this.yawAccum += Math.abs(dyaw);
    this.peakEdgeDeg = Math.max(this.peakEdgeDeg, state.edgeAngleDeg);
    this.slipSum += state.absSlipDeg;
    this.puritySum += state.carvingPurity;
    this.samples += 1;
    if (absorbing && state.surface === 'mogul') {
      this.absorbHits += 1;
    }
    this.terrainCounts[state.surface] += 1;

    if (state.trail) this.lastTrailName = `${state.trail.id} ${state.trail.name}`;
    if (state.mogulZone) {
      this.lastZoneLabel = state.mogulZone.name;
    } else if (state.treeZone) {
      this.lastZoneLabel = state.treeZone.name;
    } else if (state.trail) {
      this.lastZoneLabel = '道内压雪';
    } else {
      this.lastZoneLabel = '野雪坡面';
    }

    // Edge transition detected! Finish turn if long enough
    if (edgeSign !== 0 && edgeSign !== this.activeSign) {
      let completed: CompletedTurn | null = null;
      if (this.samples >= 8 && this.duration >= 0.34 && this.arcLen >= 3.2 && this.yawAccum >= 0.18) {
        completed = this.finalize(state);
      }
      this.resetAccum(edgeSign, state);
      return completed;
    }

    return null;
  }

  private finalize(state: SkierState): CompletedTurn {
    const avgSlip = this.slipSum / Math.max(1, this.samples);
    const avgPurity = this.puritySum / Math.max(1, this.samples);
    const rawRadius = this.arcLen / Math.max(0.18, this.yawAccum);
    const radiusM = Math.max(2.5, Math.min(55, rawRadius));

    // Classify actual technique from measured slip angle & purity
    const technique: TechniqueMode = avgSlip <= 7.8 && this.peakEdgeDeg >= 26 ? 'carve' : 'skid';

    // Classify actual turn shape from real trajectory radius
    let shape: TurnShapeMode = 'medium';
    if (radiusM < 11.8) {
      shape = 'short';
    } else if (radiusM > 21.0) {
      shape = 'long';
    }

    // Dominant terrain during the turn
    let terrain: TerrainSurface = 'groomed';
    let bestC = -1;
    for (const k of ['mogul', 'tree', 'groomed', 'offpiste'] as TerrainSurface[]) {
      if (this.terrainCounts[k] > bestC) {
        bestC = this.terrainCounts[k];
        terrain = k;
      }
    }

    // Compute realistic coaching score & feedback
    let score = 60;
    let comment = '';

    if (technique === 'carve') {
      score += Math.round((avgPurity / 100) * 28);
      score += Math.min(18, Math.round(Math.max(0, this.peakEdgeDeg - 28) * 0.55));
      if (terrain === 'groomed') {
        score += 12;
        comment =
          this.peakEdgeDeg >= 54
            ? '深立刃双轨铁路线！髋部反弓极为干净'
            : shape === 'long'
              ? '高速大弯切刃流畅，雪板抓雪稳定'
              : shape === 'short'
                ? '紧凑卡宾小弯，换刃干脆利落'
                : '道内刻滑纯净度出色，继续加深倾角';
      } else if (terrain === 'mogul') {
        score -= 8;
        comment = '蘑菇阵纯卡宾易弹飞，建议切「搓雪+屈膝吸收」';
      } else {
        comment = '野雪林间切刃胆量十足！';
      }
    } else {
      // Skidding evaluation
      const controlBonus = avgSlip >= 9 && avgSlip <= 32 ? 22 : 12;
      score += controlBonus;
      if (terrain === 'mogul') {
        score += shape === 'short' ? 22 : 12;
        if (this.absorbHits > 0) score += 10;
        comment =
          this.absorbHits > 0
            ? '蘑菇吸收完美！包顶收腿、搓雪控速稳健'
            : '搓雪过蘑菇节奏好，按住 Space 屈膝吸收更丝滑';
      } else if (terrain === 'tree') {
        score += 20;
        comment =
          shape === 'short' ? '树林穿行小弯极佳！控速灵活' : '粉雪搓雪飘逸，注意林间间距';
      } else if (state.slopeDeg >= 21) {
        score += 16;
        comment = '陡坡搓雪刷雪角合理，稳健化解坡度速度';
      } else {
        comment =
          shape === 'short'
            ? '节奏紧凑的搓雪小弯，上下身分离到位'
            : '稳健搓雪控速，道内可尝试 Tab 切「卡宾」';
      }
    }

    score = Math.max(40, Math.min(120, score));
    const grade: CompletedTurn['grade'] =
      score >= 98 ? 'S' : score >= 82 ? 'A' : score >= 65 ? 'B' : 'C';

    return {
      timestamp: performance.now(),
      technique,
      shape,
      terrain,
      radiusM: Math.round(radiusM * 10) / 10,
      peakEdgeDeg: Math.round(this.peakEdgeDeg),
      avgSlipDeg: Math.round(avgSlip * 10) / 10,
      carvingPurity: Math.round(avgPurity),
      durationSec: Math.round(this.duration * 100) / 100,
      arcLengthM: Math.round(this.arcLen * 10) / 10,
      score,
      grade,
      comment,
      trailName: this.lastTrailName,
      zoneLabel: this.lastZoneLabel,
    };
  }
}
