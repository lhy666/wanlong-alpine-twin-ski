import type {
  CameraMode,
  CompletedTurn,
  LiftData,
  ProgressStats,
  ResortData,
  SkierState,
  TechniqueMode,
  TurnShapeMode,
} from '../types/resort';

export interface QuickSpot {
  id: string;
  label: string;
  sub: string;
}

export const QUICK_SPOTS: QuickSpot[] = [
  { id: 'summit', label: '红花梁山顶', sub: '2110m' },
  { id: 'longgong', label: '龙宫大厅', sub: '滑进滑出' },
  { id: 'hailong', label: '海龙道', sub: '道内卡宾' },
  { id: 'jinlong', label: '金龙道', sub: '高速大弯' },
  { id: 'menglong', label: '猛龙道', sub: '蘑菇小弯' },
  { id: 'yunlong-tree', label: '云龙树林', sub: '野雪穿林' },
];

interface HUDCallbacks {
  onToggleTech: (mode: TechniqueMode) => void;
  onSelectShape: (shape: TurnShapeMode) => void;
  onQuickSpot: (spotId: string) => void;
  onOpenMap: () => void;
  onCycleCamera: () => void;
  onToggleMute: () => void;
}

export class HUD {
  readonly root: HTMLElement;
  private readonly resort: ResortData;
  private readonly cb: HUDCallbacks;

  private readonly elLocation: HTMLElement;
  private readonly elSurfaceBadge: HTMLElement;
  private readonly elSpeed: HTMLElement;
  private readonly elElev: HTMLElement;
  private readonly elSlope: HTMLElement;
  private readonly elEdgeDeg: HTMLElement;
  private readonly elEdgeNeedle: HTMLElement;
  private readonly elSlip: HTMLElement;
  private readonly elPurityFill: HTMLElement;
  private readonly elGForce: HTMLElement;
  private readonly elStability: HTMLElement;
  private readonly elTurnToast: HTMLElement;
  private readonly elLiftPrompt: HTMLElement;
  private readonly elProgress: HTMLElement;
  private readonly elBadgeGrid: HTMLElement;
  private readonly elMinimap: HTMLCanvasElement;
  private readonly mmCtx: CanvasRenderingContext2D;
  private readonly elRidingOverlay: HTMLElement;
  private readonly elFlash: HTMLElement;

  private turnToastTimer = 0;

  constructor(container: HTMLElement, resort: ResortData, cb: HUDCallbacks) {
    this.resort = resort;
    this.cb = cb;

    this.root = document.createElement('div');
    this.root.className = 'hud-layer';
    this.root.innerHTML = `
      <div class="collision-flash"></div>
      <div class="hud-top-left">
        <div class="brand-row">
          <span class="brand-tag">万龙滑雪场 · 双板真实模拟</span>
          <button class="hud-mini-btn" data-action="map">雪道全图 [M]</button>
          <button class="hud-mini-btn" data-action="cam">视角 [V]</button>
          <button class="hud-mini-btn" data-action="mute">音效</button>
        </div>
        <div class="location-card">
          <span class="surface-badge groomed">道内压雪</span>
          <span class="location-name">红花梁山顶 · 2110.3m</span>
        </div>
        <div class="progress-line">已打卡雪道 0/32 · 树林 0/6 · 蘑菇 0/5 · 总分 0</div>
      </div>

      <div class="hud-top-right">
        <canvas class="minimap" width="168" height="118"></canvas>
        <div class="badge-grid"></div>
      </div>

      <div class="turn-toast hidden"></div>
      <div class="lift-prompt hidden"></div>
      <div class="riding-overlay hidden"></div>

      <div class="hud-bottom-left">
        <div class="metric-main">
          <span class="speed-val">0</span>
          <span class="speed-unit">km/h</span>
        </div>
        <div class="metric-row">
          <div><label>海拔</label><span class="elev-val">2106m</span></div>
          <div><label>坡度</label><span class="slope-val">0°</span></div>
          <div><label>G值</label><span class="g-val">1.0G</span></div>
          <div><label>稳定</label><span class="stab-val">100%</span></div>
        </div>
        <div class="edge-box">
          <div class="edge-labels">
            <span>立刃角 <strong class="edge-deg">0°</strong></span>
            <span>侧滑迎角 <strong class="slip-deg">0°</strong></span>
          </div>
          <div class="edge-bar">
            <div class="edge-center"></div>
            <div class="edge-needle"></div>
          </div>
          <div class="purity-track">
            <span>卡宾纯净度</span>
            <div class="purity-bar"><div class="purity-fill"></div></div>
          </div>
        </div>
      </div>

      <div class="hud-bottom-center">
        <div class="selector-group tech-group">
          <button class="sel-btn active" data-tech="carve">卡宾 Carve</button>
          <button class="sel-btn" data-tech="skid">搓雪 Skid</button>
          <span class="key-hint">Tab / C</span>
        </div>
        <div class="selector-group shape-group">
          <button class="sel-btn" data-shape="short">1 小弯</button>
          <button class="sel-btn active" data-shape="medium">2 中弯</button>
          <button class="sel-btn" data-shape="long">3 大弯</button>
        </div>
        <div class="ctrl-hint">A/D 转向立刃 · W 推杖/低姿 · S 搓雪控速 · Space 屈膝吸收 · R 重置</div>
      </div>

      <div class="hud-bottom-right">
        <div class="spot-title">快捷空降</div>
        <div class="spot-grid">
          ${QUICK_SPOTS.map(
            (s) => `<button class="spot-btn" data-spot="${s.id}"><strong>${s.label}</strong><span>${s.sub}</span></button>`
          ).join('')}
        </div>
      </div>
    `;

    container.appendChild(this.root);

    this.elLocation = this.root.querySelector('.location-name')!;
    this.elSurfaceBadge = this.root.querySelector('.surface-badge')!;
    this.elSpeed = this.root.querySelector('.speed-val')!;
    this.elElev = this.root.querySelector('.elev-val')!;
    this.elSlope = this.root.querySelector('.slope-val')!;
    this.elEdgeDeg = this.root.querySelector('.edge-deg')!;
    this.elEdgeNeedle = this.root.querySelector('.edge-needle')!;
    this.elSlip = this.root.querySelector('.slip-deg')!;
    this.elPurityFill = this.root.querySelector('.purity-fill')!;
    this.elGForce = this.root.querySelector('.g-val')!;
    this.elStability = this.root.querySelector('.stab-val')!;
    this.elTurnToast = this.root.querySelector('.turn-toast')!;
    this.elLiftPrompt = this.root.querySelector('.lift-prompt')!;
    this.elProgress = this.root.querySelector('.progress-line')!;
    this.elBadgeGrid = this.root.querySelector('.badge-grid')!;
    this.elMinimap = this.root.querySelector('.minimap')!;
    this.mmCtx = this.elMinimap.getContext('2d')!;
    this.elRidingOverlay = this.root.querySelector('.riding-overlay')!;
    this.elFlash = this.root.querySelector('.collision-flash')!;

    this.root.querySelector('[data-action="map"]')!.addEventListener('click', () => this.cb.onOpenMap());
    this.root.querySelector('[data-action="cam"]')!.addEventListener('click', () => this.cb.onCycleCamera());
    this.root.querySelector('[data-action="mute"]')!.addEventListener('click', () => this.cb.onToggleMute());

    this.root.querySelectorAll<HTMLButtonElement>('[data-tech]').forEach((b) => {
      b.addEventListener('click', () => this.cb.onToggleTech(b.dataset.tech as TechniqueMode));
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-shape]').forEach((b) => {
      b.addEventListener('click', () => this.cb.onSelectShape(b.dataset.shape as TurnShapeMode));
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-spot]').forEach((b) => {
      b.addEventListener('click', () => this.cb.onQuickSpot(b.dataset.spot!));
    });

    this.drawMinimapStatic();
  }

  private drawMinimapStatic(): void {
    // Nothing cached needed; redrawn cleanly with skier marker
  }

  setTechUI(mode: TechniqueMode): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-tech]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tech === mode);
    });
  }

  setShapeUI(shape: TurnShapeMode): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-shape]').forEach((b) => {
      b.classList.toggle('active', b.dataset.shape === shape);
    });
  }

  setCameraLabel(mode: CameraMode): void {
    const map: Record<CameraMode, string> = { chase: '追尾', carve: '刻滑低机位', fpv: '雪镜第一人称' };
    const btn = this.root.querySelector('[data-action="cam"]');
    if (btn) btn.textContent = `视角:${map[mode]} [V]`;
  }

  setMuteLabel(muted: boolean): void {
    const btn = this.root.querySelector('[data-action="mute"]');
    if (btn) btn.textContent = muted ? '静音' : '音效';
  }

  showCompletedTurn(turn: CompletedTurn): void {
    const techLabel = turn.technique === 'carve' ? '卡宾' : '搓雪';
    const shapeLabel = turn.shape === 'short' ? '小弯' : turn.shape === 'medium' ? '中弯' : '大弯';
    const surfLabel =
      turn.terrain === 'mogul'
        ? '蘑菇'
        : turn.terrain === 'tree'
          ? '树林'
          : turn.terrain === 'groomed'
            ? '道内'
            : '野雪';
    this.elTurnToast.className = `turn-toast grade-${turn.grade}`;
    this.elTurnToast.innerHTML = `
      <div class="tt-head">
        <span class="tt-grade">${turn.grade}</span>
        <strong>${techLabel} · ${shapeLabel}</strong>
        <span class="tt-surf">${surfLabel}</span>
        <span class="tt-score">+${turn.score}</span>
      </div>
      <div class="tt-stats">半径 R=${turn.radiusM}m · 峰值立刃 ${turn.peakEdgeDeg}° · 迎角 ${turn.avgSlipDeg}°</div>
      <div class="tt-comment">${turn.comment}</div>
    `;
    this.turnToastTimer = 3.2;
  }

  setRidingLift(lift: LiftData | null, progress = 0): void {
    if (!lift) {
      this.elRidingOverlay.classList.add('hidden');
      return;
    }
    this.elRidingOverlay.classList.remove('hidden');
    this.elRidingOverlay.innerHTML = `
      <strong>正在搭乘 ${lift.name} 上山… ${Math.round(progress * 100)}%</strong>
      <span>按 Space 或 Enter 直接抵达顶站开滑</span>
    `;
  }

  update(
    dt: number,
    state: SkierState,
    stats: ProgressStats,
    nearbyLift: LiftData | null
  ): void {
    if (this.turnToastTimer > 0) {
      this.turnToastTimer -= dt;
      if (this.turnToastTimer <= 0) this.elTurnToast.classList.add('hidden');
    }

    // Location & surface badge
    const surfText: Record<string, string> = {
      groomed: '道内压雪',
      mogul: '立体蘑菇',
      tree: '树林粉雪',
      offpiste: '道外野雪',
    };
    this.elSurfaceBadge.className = `surface-badge ${state.surface}`;
    this.elSurfaceBadge.textContent = surfText[state.surface] ?? '道内压雪';

    if (state.mogulZone) {
      this.elLocation.textContent = `${state.mogulZone.name}`;
    } else if (state.treeZone) {
      this.elLocation.textContent = `${state.treeZone.name}`;
    } else if (state.trail) {
      const diffTxt =
        state.trail.difficulty === 'easy'
          ? '初级'
          : state.trail.difficulty === 'intermediate'
            ? '中级'
            : state.trail.difficulty === 'expert'
              ? '专家'
              : '高级';
      this.elLocation.textContent = `${state.trail.id} ${state.trail.name} (${diffTxt})`;
    } else {
      this.elLocation.textContent = `崇礼万龙 · 海拔 ${Math.round(state.elevM)}m`;
    }

    this.elSpeed.textContent = String(Math.round(state.speedKmh));
    this.elElev.textContent = `${Math.round(state.elevM)}m`;
    this.elSlope.textContent = `${Math.round(state.slopeDeg)}°`;
    this.elGForce.textContent = `${state.gForce.toFixed(1)}G`;
    this.elStability.textContent = `${Math.round(state.stability)}%`;

    this.elEdgeDeg.textContent = `${Math.round(state.edgeAngleDeg)}°`;
    this.elSlip.textContent = `${Math.round(state.absSlipDeg)}°`;
    const normEdge = Math.max(-1, Math.min(1, state.edgeAngle / 1.18));
    this.elEdgeNeedle.style.left = `${50 + normEdge * 44}%`;
    this.elPurityFill.style.width = `${state.carvingPurity}%`;
    this.elPurityFill.style.background =
      state.carvingPurity >= 65
        ? 'linear-gradient(90deg,#0ea5e9,#22d3ee)'
        : 'linear-gradient(90deg,#f59e0b,#ef4444)';

    this.elFlash.style.opacity = String(state.hitFlash * 0.38);

    // Lift prompt
    if (nearbyLift) {
      this.elLiftPrompt.classList.remove('hidden');
      this.elLiftPrompt.textContent = `按 E 搭乘 ${nearbyLift.name} 返回高处`;
    } else {
      this.elLiftPrompt.classList.add('hidden');
    }

    // Real 1:1 GPS coordinates + progress & skied distance/drop
    const lat = (-state.z / 111050.0) + 40.962;
    const lon = (state.x / 84059.7) + 115.38825;
    this.elProgress.textContent = `雪道 ${stats.visitedTrails.size}/32 · 树林 ${stats.visitedTreeZones.size}/6 · 蘑菇 ${stats.visitedMogulZones.size}/5 · ${Math.round(state.distanceM)}m / 落差${Math.round(state.verticalM)}m · ${lat.toFixed(4)}°N ${lon.toFixed(4)}°E`;

    const combos: [string, string][] = [
      ['carve:short', '卡小'],
      ['carve:medium', '卡中'],
      ['carve:long', '卡大'],
      ['skid:short', '搓小'],
      ['skid:medium', '搓中'],
      ['skid:long', '搓大'],
    ];
    this.elBadgeGrid.innerHTML = combos
      .map(
        ([k, lbl]) =>
          `<span class="combo-chip ${stats.comboBadges.has(k) ? 'lit' : ''}">${lbl}</span>`
      )
      .join('');

    this.drawMinimap(state);
  }

  private drawMinimap(state: SkierState): void {
    const ctx = this.mmCtx;
    const W = this.elMinimap.width;
    const H = this.elMinimap.height;
    const b = this.resort.bounds;
    const toMM = (wx: number, wz: number): [number, number] => [
      8 + ((b.maxX - wx) / (b.maxX - b.minX)) * (W - 16),
      8 + ((b.maxZ - wz) / (b.maxZ - b.minZ)) * (H - 16),
    ];

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fillRect(0, 0, W, H);

    // Tree zones
    for (const tz of this.resort.treeZones) {
      ctx.beginPath();
      tz.polygon.forEach((p, idx) => {
        const [x, y] = toMM(p[0], p[1]);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.34)';
      ctx.fill();
    }

    // All 32 trails
    for (const tr of this.resort.trails) {
      ctx.beginPath();
      tr.points.forEach((p, idx) => {
        const [x, y] = toMM(p[0], p[2]);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle =
        tr.difficulty === 'easy'
          ? '#4ade80'
          : tr.difficulty === 'intermediate'
            ? '#60a5fa'
            : tr.difficulty === 'expert'
              ? '#f87171'
              : '#cbd5e1';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // Mogul highlights
    for (const mz of this.resort.mogulZones) {
      ctx.beginPath();
      mz.points.forEach((p, idx) => {
        const [x, y] = toMM(p[0], p[2]);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#fb923c';
      ctx.lineWidth = 2.1;
      ctx.stroke();
    }

    // Player dot & heading
    const [px, py] = toMM(state.x, state.z);
    ctx.beginPath();
    ctx.arc(px, py, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = '#facc15';
    ctx.fill();
  }
}
