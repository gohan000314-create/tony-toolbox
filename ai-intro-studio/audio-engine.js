/**
 * Web Audio API 物理建模音效引擎
 * 支持：实时预览播放 + 导出视频同步混录（MediaStreamDestination）
 * 音效包含：定制静音机械键盘 / Mac 轻脆薄膜键盘、双段鼠标微动点击声、发送气泡提示音
 */

class IntroAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.noiseBuffer = null;
    this.activeDest = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: 48000 });
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.85;
      this.masterGain.connect(this.ctx.destination);
      this._buildNoiseBuffer();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume();
    }
    return this.ctx;
  }

  _buildNoiseBuffer() {
    const sr = this.ctx.sampleRate;
    const length = Math.floor(sr * 0.5);
    const buf = this.ctx.createBuffer(1, length, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
  }

  /**
   * 为视频导出创建独立混音目标（同时可监听或静音导出）
   */
  createExportStream(monitor = false) {
    const ctx = this.ensureContext();
    const dest = ctx.createMediaStreamDestination();
    this.activeDest = dest;
    this.masterGain.disconnect();
    this.masterGain.connect(dest);
    if (monitor) {
      this.masterGain.connect(ctx.destination);
    }
    return dest.stream;
  }

  /**
   * 导出结束后恢复扬声器直连
   */
  restorePlaybackOutput() {
    if (!this.ctx || !this.masterGain) return;
    this.masterGain.disconnect();
    this.masterGain.connect(this.ctx.destination);
    this.activeDest = null;
  }

  /**
   * 合成单次按键敲击声
   * @param {number} when AudioContext 绝对时间（秒）
   * @param {object} opts { style: 'thock' | 'mac' | 'off', isSpaceOrPunct, isFinal, pan }
   */
  playKey(when, opts = {}) {
    const { style = "thock", isSpaceOrPunct = false, isFinal = false, pan = 0 } = opts;
    if (style === "off") return;
    const ctx = this.ensureContext();
    const t = Math.max(ctx.currentTime + 0.001, when);

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-0.5, Math.min(0.5, pan)), t);
    panner.connect(this.masterGain);

    const isMac = style === "mac";

    // 1. 键帽触击高频瞬态
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(
      isMac ? 4200 + Math.random() * 900 : 2800 + Math.random() * 800,
      t
    );
    bp.Q.setValueAtTime(isMac ? 1.8 : 1.2, t);

    const clickGain = ctx.createGain();
    const clickAmp = (isMac ? 0.32 : 0.28) * (isSpaceOrPunct ? 0.72 : 1.0) * (isFinal ? 1.2 : 1.0);
    clickGain.gain.setValueAtTime(0.0001, t);
    clickGain.gain.linearRampToValueAtTime(clickAmp, t + 0.0008);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, t + (isMac ? 0.011 : 0.016));

    noise.connect(bp);
    bp.connect(clickGain);
    clickGain.connect(panner);
    noise.start(t);
    noise.stop(t + 0.03);

    // 2. 轴体/底壳温润 Thock 共振
    const osc = ctx.createOscillator();
    osc.type = "sine";
    let baseFreq = isSpaceOrPunct
      ? 160 + Math.random() * 35
      : (isMac ? 310 : 225) + Math.random() * 65;
    if (isFinal) baseFreq = isMac ? 380 : 310;
    osc.frequency.setValueAtTime(baseFreq * 1.45, t);
    osc.frequency.exponentialRampToValueAtTime(baseFreq, t + 0.008);

    const bodyGain = ctx.createGain();
    const bodyAmp = (isMac ? 0.18 : 0.36) * (0.85 + Math.random() * 0.25) * (isFinal ? 1.15 : 1.0);
    bodyGain.gain.setValueAtTime(0.0001, t);
    bodyGain.gain.linearRampToValueAtTime(bodyAmp, t + 0.0012);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + (isMac ? 0.022 : 0.038));

    osc.connect(bodyGain);
    bodyGain.connect(panner);
    osc.start(t);
    osc.stop(t + 0.05);
  }

  /**
   * 合成鼠标微动开关点击声 (Down / Up)
   */
  playMouseClick(when, isDown = true, style = "thock") {
    if (style === "off") return;
    const ctx = this.ensureContext();
    const t = Math.max(ctx.currentTime + 0.001, when);

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(0.22, t);
    panner.connect(this.masterGain);

    // 高频清脆微动瞬态
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = "bandpass";
    hp.frequency.setValueAtTime(isDown ? 3400 : 4400, t);
    hp.Q.setValueAtTime(1.5, t);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, t);
    nGain.gain.linearRampToValueAtTime(isDown ? 0.48 : 0.26, t + 0.0006);
    nGain.gain.exponentialRampToValueAtTime(0.0001, t + (isDown ? 0.012 : 0.009));

    noise.connect(hp);
    hp.connect(nGain);
    nGain.connect(panner);
    noise.start(t);
    noise.stop(t + 0.025);

    // 微动弹片体声
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(isDown ? 560 : 780, t);
    osc.frequency.exponentialRampToValueAtTime(isDown ? 240 : 420, t + 0.014);

    const oGain = ctx.createGain();
    oGain.gain.setValueAtTime(0.0001, t);
    oGain.gain.linearRampToValueAtTime(isDown ? 0.34 : 0.16, t + 0.0008);
    oGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);

    osc.connect(oGain);
    oGain.connect(panner);
    osc.start(t);
    osc.stop(t + 0.03);
  }

  /**
   * 合成克制高级发送气泡上扬提示音 + 轻柔滑风
   */
  playSendChime(when, style = "thock") {
    if (style === "off") return;
    const ctx = this.ensureContext();
    const t = Math.max(ctx.currentTime + 0.001, when);

    // 双音柔和上扬 (D5 -> A5)
    const notes = [
      { freq: 587.33, delay: 0, amp: 0.16, dur: 0.19 },
      { freq: 880.0, delay: 0.048, amp: 0.13, dur: 0.26 },
    ];
    for (const n of notes) {
      const start = t + n.delay;
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(n.freq * 0.96, start);
      osc.frequency.exponentialRampToValueAtTime(n.freq, start + 0.025);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(n.amp, start + 0.009);
      g.gain.exponentialRampToValueAtTime(0.0001, start + n.dur);

      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + n.dur + 0.02);
    }

    // 极轻空气感滑风
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(900, t);
    lp.frequency.exponentialRampToValueAtTime(2200, t + 0.12);
    lp.frequency.exponentialRampToValueAtTime(600, t + 0.24);

    const wGain = ctx.createGain();
    wGain.gain.setValueAtTime(0.0001, t);
    wGain.gain.linearRampToValueAtTime(0.065, t + 0.07);
    wGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);

    noise.connect(lp);
    lp.connect(wGain);
    wGain.connect(this.masterGain);
    noise.start(t);
    noise.stop(t + 0.28);
  }
}

window.IntroAudioEngine = IntroAudioEngine;
