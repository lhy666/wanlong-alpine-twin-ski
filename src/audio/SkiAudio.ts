import type { SkierState } from '../types/resort';

/**
 * Procedural WebAudio ski soundscape:
 * - High-pitched crystalline zip when carving cleanly on groomed corduroy
 * - Broad scraping whoosh when skidding / hockey-stopping
 * - Soft muffled rush in Wanlong powder trees
 * - Dynamic mountain wind proportional to airspeed
 * - Crisp click on pole plant
 */
export class SkiAudio {
  private ctx: AudioContext | null = null;
  private carveGain: GainNode | null = null;
  private skidGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private muted = false;
  private unlocked = false;
  private lastPoleTimer = 0;

  unlock(): void {
    if (this.unlocked) return;
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.unlocked = true;

      // White noise buffer for snow & wind
      const sr = this.ctx.sampleRate;
      const buf = this.ctx.createBuffer(1, sr * 2, sr);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      const makeLoop = () => {
        const src = this.ctx!.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.start();
        return src;
      };

      // Carve hiss (high bandpass crystalline ice edge)
      const carveSrc = makeLoop();
      const carveFilter = this.ctx.createBiquadFilter();
      carveFilter.type = 'bandpass';
      carveFilter.frequency.value = 2600;
      carveFilter.Q.value = 2.8;
      this.carveGain = this.ctx.createGain();
      this.carveGain.gain.value = 0;
      carveSrc.connect(carveFilter).connect(this.carveGain).connect(this.ctx.destination);

      // Skid scrape (mid-low broader roar)
      const skidSrc = makeLoop();
      const skidFilter = this.ctx.createBiquadFilter();
      skidFilter.type = 'bandpass';
      skidFilter.frequency.value = 720;
      skidFilter.Q.value = 0.85;
      this.skidGain = this.ctx.createGain();
      this.skidGain.gain.value = 0;
      skidSrc.connect(skidFilter).connect(this.skidGain).connect(this.ctx.destination);

      // Wind rush (lowpass)
      const windSrc = makeLoop();
      const windFilter = this.ctx.createBiquadFilter();
      windFilter.type = 'lowpass';
      windFilter.frequency.value = 380;
      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0;
      windSrc.connect(windFilter).connect(this.windGain).connect(this.ctx.destination);
    } catch {
      // Ignore WebAudio failures in headless environments
    }
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.muted) this.silence();
    return this.muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  silence(): void {
    if (!this.ctx || !this.carveGain || !this.skidGain || !this.windGain) return;
    const now = this.ctx.currentTime;
    this.carveGain.gain.setTargetAtTime(0, now, 0.05);
    this.skidGain.gain.setTargetAtTime(0, now, 0.05);
    this.windGain.gain.setTargetAtTime(0, now, 0.05);
  }

  update(state: SkierState): void {
    if (!this.ctx || !this.carveGain || !this.skidGain || !this.windGain || this.muted) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined);
    }
    const now = this.ctx.currentTime;
    const spNorm = Math.min(1, state.speed / 22);
    const windVol = spNorm * spNorm * 0.09;

    const onSnow = !state.isAirborne && state.speed > 1.5;
    const carveVol = onSnow ? (state.carvingPurity / 100) * (state.edgeAngleDeg / 60) * spNorm * 0.08 : 0;
    const powderMul = state.surface === 'tree' ? 0.65 : 1.0;
    const skidVol = onSnow ? Math.min(1, state.absSlipDeg / 20) * spNorm * 0.14 * powderMul : 0;

    this.windGain.gain.setTargetAtTime(windVol, now, 0.08);
    this.carveGain.gain.setTargetAtTime(carveVol, now, 0.05);
    this.skidGain.gain.setTargetAtTime(skidVol, now, 0.05);

    if (state.polePlantTimer > 0.22 && this.lastPoleTimer <= 0.22) {
      this.playPoleClick();
    }
    this.lastPoleTimer = state.polePlantTimer;
  }

  private playPoleClick(): void {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.045);
    g.gain.setValueAtTime(0.05, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(g).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.055);
  }
}
