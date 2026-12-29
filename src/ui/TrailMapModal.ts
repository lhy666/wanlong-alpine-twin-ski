import type { ProgressStats, ResortData, TrailData } from '../types/resort';

export type MapFilter = 'all' | 'easy' | 'intermediate' | 'advanced' | 'tree' | 'mogul';

interface TrailMapCallbacks {
  onSelectTrail: (trail: TrailData) => void;
  onSelectTreeZone: (zoneId: string) => void;
  onSelectMogulZone: (zoneId: string) => void;
  onClose: () => void;
}

/**
 * Interactive full-resort trail map matching the real Wanlong orientation:
 * South (Honghualiang summit 2110.3m) on TOP, North (base lodge & Shuanglong Hotel) on BOTTOM,
 * East (Long Dragon #1) on LEFT, West (Wucailong / Huanglong #30/#32) on RIGHT.
 */
export class TrailMapModal {
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly listEl: HTMLElement;
  private readonly resort: ResortData;
  private readonly dem: Float32Array | null;
  private readonly cb: TrailMapCallbacks;
  private contourCanvas: HTMLCanvasElement | null = null;
  private filter: MapFilter = 'all';
  private stats: ProgressStats | null = null;
  private playerPos: [number, number] = [0, 0];

  constructor(resort: ResortData, cb: TrailMapCallbacks, dem: Float32Array | null = null) {
    this.resort = resort;
    this.dem = dem;
    this.cb = cb;

    this.el = document.createElement('div');
    this.el.className = 'trail-map-backdrop hidden';
    this.el.innerHTML = `
      <div class="trail-map-modal">
        <div class="tm-header">
          <div>
            <h2>万龙滑雪场 · 全山 32 雪道交互地图</h2>
            <p class="tm-sub">真实红花梁地形（南上北下视角：山顶 2110.3m 在上 · 东区长龙在左 · 西区五彩龙在右）</p>
          </div>
          <button class="tm-close" data-action="close">关闭 [M / Esc]</button>
        </div>
        <div class="tm-filters">
          <button class="tm-pill active" data-filter="all">全部 (32道)</button>
          <button class="tm-pill easy" data-filter="easy">初级道 (4)</button>
          <button class="tm-pill intermediate" data-filter="intermediate">中级道 (9)</button>
          <button class="tm-pill advanced" data-filter="advanced">高级/专家道 (19)</button>
          <button class="tm-pill tree" data-filter="tree">树林野雪 (6)</button>
          <button class="tm-pill mogul" data-filter="mogul">立体蘑菇 (5)</button>
        </div>
        <div class="tm-body">
          <div class="tm-canvas-wrap">
            <canvas width="760" height="520"></canvas>
            <div class="tm-legend">
              <span><i style="background:#22c55e"></i>初级</span>
              <span><i style="background:#3b82f6"></i>中级</span>
              <span><i style="background:#111827"></i>高级</span>
              <span><i style="background:#dc2626"></i>专家陡坡</span>
              <span><i style="background:#10b981;opacity:.6"></i>树林</span>
              <span><i style="background:#f97316"></i>蘑菇</span>
              <span><i style="background:#ef4444;border-radius:0"></i>索道</span>
            </div>
          </div>
          <div class="tm-list"></div>
        </div>
      </div>
    `;

    this.canvas = this.el.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.listEl = this.el.querySelector('.tm-list')!;

    this.el.querySelector('[data-action="close"]')!.addEventListener('click', () => this.cb.onClose());
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.cb.onClose();
    });

    this.el.querySelectorAll<HTMLButtonElement>('.tm-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filter = (btn.dataset.filter as MapFilter) ?? 'all';
        this.el.querySelectorAll('.tm-pill').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.render();
      });
    });
  }

  private worldToCanvas(wx: number, wz: number): [number, number] {
    const b = this.resort.bounds;
    const pad = 28;
    const cw = this.canvas.width - pad * 2;
    const ch = this.canvas.height - pad * 2;
    // Wanlong official orientation: East (+X) on LEFT, Summit (+Z) on TOP
    const nx = (b.maxX - wx) / (b.maxX - b.minX);
    const ny = (b.maxZ - wz) / (b.maxZ - b.minZ);
    return [pad + nx * cw, pad + ny * ch];
  }

  show(stats: ProgressStats, playerX: number, playerZ: number): void {
    this.stats = stats;
    this.playerPos = [playerX, playerZ];
    this.el.classList.remove('hidden');
    this.render();
  }

  hide(): void {
    this.el.classList.add('hidden');
  }

  isOpen(): boolean {
    return !this.el.classList.contains('hidden');
  }

  private render(): void {
    this.drawCanvas();
    this.renderList();
  }

  private drawCanvas(): void {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);

    // Subtle elevation-style icy backdrop + real 50m DEM contour bands
    if (this.dem && !this.contourCanvas) {
      const off = document.createElement('canvas');
      off.width = W;
      off.height = H;
      const octx = off.getContext('2d')!;
      const img = octx.createImageData(W, H);
      const b = this.resort.bounds;
      const pad = 28;
      const cw = W - pad * 2;
      const ch = H - pad * 2;
      for (let py = 0; py < H; py++) {
        const ny = (py - pad) / ch;
        const wz = b.maxZ - ny * (b.maxZ - b.minZ);
        const v = Math.max(0, Math.min(b.nz - 1, Math.round(((wz - b.minZ) / (b.maxZ - b.minZ)) * (b.nz - 1))));
        for (let px = 0; px < W; px++) {
          const nx = (px - pad) / cw;
          const wx = b.maxX - nx * (b.maxX - b.minX);
          const u = Math.max(0, Math.min(b.nx - 1, Math.round(((wx - b.minX) / (b.maxX - b.minX)) * (b.nx - 1))));
          const idx = (py * W + px) * 4;
          if (nx < 0 || nx > 1 || ny < 0 || ny > 1) {
            img.data[idx] = 224; img.data[idx + 1] = 236; img.data[idx + 2] = 248; img.data[idx + 3] = 255;
            continue;
          }
          const elev = this.dem[v * b.nx + u] + b.elevOffset;
          const elevR = this.dem[v * b.nx + Math.min(b.nx - 1, u + 1)] + b.elevOffset;
          const elevD = this.dem[Math.min(b.nz - 1, v + 1) * b.nx + u] + b.elevOffset;
          const t = Math.max(0, Math.min(1, (elev - 1550) / 565));
          // Banded hypsometric snow tint
          const band = Math.floor(elev / 50);
          const isLine = Math.floor(elevR / 50) !== band || Math.floor(elevD / 50) !== band;
          const isMajor = (band % 2 === 0) && (Math.floor(elevR / 100) !== Math.floor(elev / 100) || Math.floor(elevD / 100) !== Math.floor(elev / 100));
          let r = 200 + t * 44;
          let g = 219 + t * 29;
          let bl = 237 + t * 17;
          if (isMajor) {
            r -= 48; g -= 42; bl -= 32;
          } else if (isLine) {
            r -= 24; g -= 20; bl -= 14;
          }
          img.data[idx] = Math.max(0, Math.min(255, r));
          img.data[idx + 1] = Math.max(0, Math.min(255, g));
          img.data[idx + 2] = Math.max(0, Math.min(255, bl));
          img.data[idx + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      this.contourCanvas = off;
    }
    if (this.contourCanvas) {
      ctx.drawImage(this.contourCanvas, 0, 0);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, '#eef5fc');
      grad.addColorStop(0.5, '#dbe9f7');
      grad.addColorStop(1, '#c8dcee');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }

    // Compass orientation captions
    ctx.fillStyle = '#475569';
    ctx.font = 'bold 12px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('▲ 南 · 红花梁山顶 2110.3m（1/2/5/6/新7索直达）', W / 2, 18);
    ctx.fillText('▼ 北 · 万龙雪具大厅 / 双龙酒店 1656m', W / 2, H - 8);
    ctx.save();
    ctx.translate(14, H / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('东区 · 长龙 / 玉龙', 0, 0);
    ctx.restore();
    ctx.save();
    ctx.translate(W - 14, H / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillText('西区 · 五彩龙 / 黄龙', 0, 0);
    ctx.restore();

    // 1. Tree-run glade polygons
    for (const tz of this.resort.treeZones) {
      const dim = this.filter !== 'all' && this.filter !== 'tree';
      ctx.beginPath();
      tz.polygon.forEach((p, idx) => {
        const [cx, cy] = this.worldToCanvas(p[0], p[1]);
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.closePath();
      ctx.fillStyle = dim ? 'rgba(16,185,129,0.08)' : 'rgba(16,185,129,0.28)';
      ctx.fill();
      ctx.strokeStyle = dim ? 'rgba(5,150,105,0.2)' : 'rgba(5,150,105,0.85)';
      ctx.lineWidth = dim ? 1 : 2;
      ctx.stroke();
    }

    // 2. All 32 Trails (draw polylines first, then de-overlapped numbered pill badges with leader lines)
    const diffCol: Record<string, string> = {
      easy: '#16a34a',
      intermediate: '#2563eb',
      advanced: '#0f172a',
      expert: '#dc2626',
    };
    interface BadgeNode {
      id: number;
      ax: number;
      ay: number;
      x: number;
      y: number;
      color: string;
    }
    const badges: BadgeNode[] = [];

    for (const tr of this.resort.trails) {
      const matches =
        this.filter === 'all' ||
        (this.filter === 'easy' && tr.difficulty === 'easy') ||
        (this.filter === 'intermediate' && tr.difficulty === 'intermediate') ||
        (this.filter === 'advanced' && (tr.difficulty === 'advanced' || tr.difficulty === 'expert')) ||
        (this.filter === 'mogul' && tr.hasMoguls) ||
        (this.filter === 'tree' && tr.hasTreeAccess);

      ctx.beginPath();
      tr.points.forEach((p, idx) => {
        const [cx, cy] = this.worldToCanvas(p[0], p[2]);
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.strokeStyle = diffCol[tr.difficulty] ?? '#2563eb';
      ctx.globalAlpha = matches ? 0.94 : 0.14;
      ctx.lineWidth = matches ? (tr.difficulty === 'expert' ? 4.2 : 3.1) : 1.5;
      ctx.lineCap = 'round';
      ctx.stroke();

      if (matches) {
        const frac = 0.24 + ((tr.id * 0.19) % 0.52);
        const mid = tr.points[Math.min(tr.points.length - 1, Math.floor(tr.points.length * frac))];
        const [ax, ay] = this.worldToCanvas(mid[0], mid[2]);
        badges.push({
          id: tr.id,
          ax,
          ay,
          x: ax,
          y: ay,
          color: diffCol[tr.difficulty] ?? '#0f172a',
        });
      }
    }
    ctx.globalAlpha = 1;

    // 3. Mogul ribbons (drawn under badges so central trail numbers stay crystal clear!)
    for (const mz of this.resort.mogulZones) {
      const dim = this.filter !== 'all' && this.filter !== 'mogul';
      ctx.beginPath();
      mz.points.forEach((p, idx) => {
        const [cx, cy] = this.worldToCanvas(p[0], p[2]);
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = dim ? 'rgba(234,88,12,0.22)' : 'rgba(234,88,12,0.82)';
      ctx.lineWidth = dim ? 2 : 4.2;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 4. Lifts (full multi-vertex paths + real OSM pylon ticks + labels!)
    for (const lift of this.resort.lifts) {
      if (lift.type === 'magic_carpet') continue;
      const pts = lift.points && lift.points.length >= 2 ? lift.points : [lift.base, lift.top];
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const [lx, ly] = this.worldToCanvas(p[0], p[2]);
        if (idx === 0) ctx.moveTo(lx, ly);
        else ctx.lineTo(lx, ly);
      });
      ctx.strokeStyle = lift.type === 'gondola' ? 'rgba(220,38,38,0.68)' : 'rgba(51,65,85,0.52)';
      ctx.lineWidth = lift.type === 'gondola' ? 2.0 : 1.4;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw tiny pylon dots from exact real-world OSM towers
      ctx.fillStyle = lift.type === 'gondola' ? '#b91c1c' : '#334155';
      for (const py of lift.pylons ?? []) {
        const [tx, ty] = this.worldToCanvas(py[0], py[2]);
        ctx.fillRect(tx - 1.2, ty - 1.2, 2.4, 2.4);
      }

      // Label lift at 20% from base with soft white halo for crisp readability over dense trails
      const lblPt = pts[Math.min(pts.length - 1, Math.floor(pts.length * 0.2))];
      const [lx, ly] = this.worldToCanvas(lblPt[0], lblPt[2]);
      const shortName = lift.name.split('（')[0];
      ctx.font = 'bold 9px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.strokeText(shortName, lx, ly - 4);
      ctx.fillStyle = lift.type === 'gondola' ? '#991b1b' : '#334155';
      ctx.fillText(shortName, lx, ly - 4);
    }

    // 4b. Exact 1:1 OSM building footprints
    for (const b of this.resort.buildings ?? []) {
      if (b.footprint.length < 3) continue;
      ctx.beginPath();
      b.footprint.forEach((p, idx) => {
        const [bx, by] = this.worldToCanvas(p[0], p[1]);
        if (idx === 0) ctx.moveTo(bx, by);
        else ctx.lineTo(bx, by);
      });
      ctx.closePath();
      ctx.fillStyle =
        b.archetype === 'julongdian_complex' || b.archetype === 'shuanglong_hotel'
          ? 'rgba(146, 64, 14, 0.85)'
          : 'rgba(51, 65, 85, 0.72)';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // Iterative repulsion to separate dense central trail badges
    const minDist = 17.5;
    for (let iter = 0; iter < 18; iter++) {
      for (let i = 0; i < badges.length; i++) {
        for (let j = i + 1; j < badges.length; j++) {
          const a = badges[i];
          const b = badges[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 0.01;
          if (d < minDist) {
            const push = (minDist - d) * 0.5;
            const ux = dx / d;
            const uy = dy / d;
            a.x -= ux * push;
            a.y -= uy * push;
            b.x += ux * push;
            b.y += uy * push;
          }
        }
        // Soft pull back toward anchor & keep inside canvas bounds
        const a = badges[i];
        a.x += (a.ax - a.x) * 0.05;
        a.y += (a.ay - a.y) * 0.05;
        a.x = Math.max(36, Math.min(W - 36, a.x));
        a.y = Math.max(30, Math.min(H - 28, a.y));
      }
    }

    // Draw leader lines & numbered badges ON TOP
    for (const bd of badges) {
      if (Math.hypot(bd.x - bd.ax, bd.y - bd.ay) > 9) {
        ctx.beginPath();
        ctx.moveTo(bd.ax, bd.ay);
        ctx.lineTo(bd.x, bd.y);
        ctx.strokeStyle = 'rgba(15,23,42,0.45)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.fillStyle = bd.color;
      ctx.beginPath();
      ctx.arc(bd.x, bd.y, 7.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 8.5px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${bd.id}`, bd.x, bd.y + 0.5);
    }
    ctx.textBaseline = 'alphabetic';

    // 5. Player marker
    const [px, py] = this.worldToCanvas(this.playerPos[0], this.playerPos[1]);
    ctx.beginPath();
    ctx.arc(px, py, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#facc15';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
  }

  private renderList(): void {
    this.listEl.innerHTML = '';

    if (this.filter === 'tree') {
      for (const tz of this.resort.treeZones) {
        const done = this.stats?.visitedTreeZones.has(tz.id);
        const card = document.createElement('button');
        card.className = 'tm-card tree-card';
        card.innerHTML = `
          <div class="tm-card-top">
            <span class="tm-badge tree">🌲 树林野雪</span>
            <span class="tm-status">${done ? '✓ 已打卡' : '点击空降'}</span>
          </div>
          <strong>${tz.name}</strong>
          <p>${tz.description}</p>
        `;
        card.addEventListener('click', () => {
          this.cb.onSelectTreeZone(tz.id);
          this.cb.onClose();
        });
        this.listEl.appendChild(card);
      }
      return;
    }

    if (this.filter === 'mogul') {
      for (const mz of this.resort.mogulZones) {
        const done = this.stats?.visitedMogulZones.has(mz.id);
        const card = document.createElement('button');
        card.className = 'tm-card mogul-card';
        card.innerHTML = `
          <div class="tm-card-top">
            <span class="tm-badge mogul">⛰ 立体蘑菇</span>
            <span class="tm-status">${done ? '✓ 已打卡' : '点击空降'}</span>
          </div>
          <strong>${mz.name}</strong>
          <p>${mz.description}</p>
        `;
        card.addEventListener('click', () => {
          this.cb.onSelectMogulZone(mz.id);
          this.cb.onClose();
        });
        this.listEl.appendChild(card);
      }
      return;
    }

    const diffLabel: Record<string, string> = {
      easy: '初级',
      intermediate: '中级',
      advanced: '高级',
      expert: '专家',
    };

    const filtered = this.resort.trails.filter((tr) => {
      if (this.filter === 'all') return true;
      if (this.filter === 'easy') return tr.difficulty === 'easy';
      if (this.filter === 'intermediate') return tr.difficulty === 'intermediate';
      if (this.filter === 'advanced') return tr.difficulty === 'advanced' || tr.difficulty === 'expert';
      return true;
    });

    for (const tr of filtered) {
      const done = this.stats?.visitedTrails.has(tr.id);
      const card = document.createElement('button');
      card.className = `tm-card diff-${tr.difficulty}`;
      card.innerHTML = `
        <div class="tm-card-top">
          <span class="tm-badge ${tr.difficulty}">${tr.id} · ${diffLabel[tr.difficulty]}</span>
          <span class="tm-status">${done ? '✓ 已打卡' : `${tr.lengthM}m`}</span>
        </div>
        <strong>${tr.name} <small>${tr.startElevM}m → ${tr.endElevM}m</small></strong>
        <p>均坡 ${tr.avgSlopeDeg}°/最大 ${tr.maxSlopeDeg}° · ${tr.hasMoguls ? '⛰蘑菇 · ' : ''}${tr.hasTreeAccess ? '🌲树林 · ' : ''}${tr.recommendedTech}</p>
      `;
      card.addEventListener('click', () => {
        this.cb.onSelectTrail(tr);
        this.cb.onClose();
      });
      this.listEl.appendChild(card);
    }
  }
}
