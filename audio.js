/**
 * 脆皮草本仔 — Web Audio 分层 ASMR 拟音 & 实时触感适配层 (v2 / matcha8)
 * 升级重点：
 * - 连续速度映射麻薯揉声（looping pinkBuffer + 动态带通滤波 + 随机微屑气泡，彻底告别 72ms 匀速打点声！）
 * - 静止立即归零静音，静音开关 3ms 内切断主输出与连续揉声
 * - 按压瞬间同步触发触觉反馈（不再等到松手才触发），Android 保留真马达短尖峰节奏；
 *   iOS 如实区分接口尝试（switch 轻触）与系统可能忽略的平台边界，配合低频瞬态与零延迟屏震补偿
 * - 35 次 75ms 高频连击仍保持 Buses DynamicsCompressor 防爆音零削波
 * 严格在用户首次手势内创建/解锁 AudioContext，待机绝不自动出声。
 */
(function (global) {
  'use strict';

  class CrispyAudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.output = null;
      this.noiseBuffer = null;
      this.pinkBuffer = null;
      this.crackImpulseBuffer = null;
      this.dragSrc = null;
      this.dragFilter = null;
      this.dragGain = null;
      this.dragPan = null;
      this.dragActive = false;
      this.lastPopAt = 0;
      this.lastSwitchAt = 0;
      this._enabled = true;
      this.hapticEnabled = true;
      this.canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
      this.isIOS = typeof navigator !== 'undefined' && (
        /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
      );
      this.canSwitch = this.isIOS && !this.canVibrate && typeof document !== 'undefined' && ('switch' in document.createElement('input'));
      this.busyUntil = 0;
    }

    get enabled() { return this._enabled; }
    set enabled(on) {
      this._enabled = Boolean(on);
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      if (this.output) {
        const volume = this.output.gain;
        volume.cancelScheduledValues(t);
        volume.setTargetAtTime(this._enabled ? 0.9 : 0, t, 0.003);
      }
      if (!this._enabled && this.dragGain) {
        this.dragGain.gain.cancelScheduledValues(t);
        this.dragGain.gain.setTargetAtTime(0, t, 0.003);
        this.dragActive = false;
      }
    }

    unlock() {
      if (!this._enabled) return false;
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return false;
      if (!this.ctx) {
        try { this.ctx = new AudioCtx({ latencyHint: 'interactive' }); }
        catch { try { this.ctx = new AudioCtx(); } catch { return false; } }

        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(60, this.ctx.currentTime);
        hp.Q.setValueAtTime(0.7, this.ctx.currentTime);

        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-14, this.ctx.currentTime);
        comp.knee.setValueAtTime(16, this.ctx.currentTime);
        comp.ratio.setValueAtTime(6, this.ctx.currentTime);
        comp.attack.setValueAtTime(0.002, this.ctx.currentTime);
        comp.release.setValueAtTime(0.11, this.ctx.currentTime);

        const air = this.ctx.createBiquadFilter();
        air.type = 'highshelf';
        air.frequency.setValueAtTime(4800, this.ctx.currentTime);
        air.gain.setValueAtTime(1.8, this.ctx.currentTime);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.9, this.ctx.currentTime);

        hp.connect(comp);
        comp.connect(air);
        air.connect(gain);
        gain.connect(this.ctx.destination);
        this.master = hp;
        this.output = gain;

        this._buildBuffers();
      }
      if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
        this.ctx.resume().catch(() => {});
      }
      return true;
    }

    _out() {
      return this.master || this.ctx.destination;
    }

    _buildBuffers() {
      const ctx = this.ctx;
      const sr = ctx.sampleRate;

      const whiteLen = Math.floor(sr * 0.44);
      const white = ctx.createBuffer(1, whiteLen, sr);
      const wData = white.getChannelData(0);
      for (let i = 0; i < whiteLen; i++) {
        wData[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = white;

      // 无缝循环粉红噪（1.2s，用于连续绵密麻薯揉压声，头尾做 25ms 交叉淡化防咔哒接缝）
      const pinkLen = Math.floor(sr * 1.2);
      const pink = ctx.createBuffer(1, pinkLen, sr);
      const pData = pink.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < pinkLen; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
      const xfade = Math.floor(sr * 0.025);
      for (let i = 0; i < xfade; i++) {
        const k = i / xfade;
        pData[pinkLen - xfade + i] = pData[pinkLen - xfade + i] * (1 - k) + pData[i] * k;
      }
      this.pinkBuffer = pink;

      const impLen = Math.floor(sr * 0.085);
      const imp = ctx.createBuffer(1, impLen, sr);
      const iData = imp.getChannelData(0);
      for (let i = 0; i < impLen; i++) {
        const t = i / sr;
        const env = Math.exp(-t * 155);
        const microSpike = (Math.random() < 0.055) ? (Math.random() < 0.5 ? -1 : 1) : (Math.random() * 2 - 1) * 0.42;
        iData[i] = microSpike * env * 1.35;
      }
      this.crackImpulseBuffer = imp;
    }

    _ensureDragVoice() {
      if (this.dragSrc || !this.ctx || !this.pinkBuffer) return;
      const src = this.ctx.createBufferSource();
      src.buffer = this.pinkBuffer;
      src.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(520, this.ctx.currentTime);
      filter.Q.setValueAtTime(1.85, this.ctx.currentTime);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0, this.ctx.currentTime);

      src.connect(filter);
      filter.connect(gain);
      if (typeof this.ctx.createStereoPanner === 'function') {
        const pan = this.ctx.createStereoPanner();
        pan.pan.setValueAtTime(0, this.ctx.currentTime);
        gain.connect(pan);
        pan.connect(this._out());
        this.dragPan = pan;
      } else {
        gain.connect(this._out());
      }
      src.start();
      this.dragSrc = src;
      this.dragFilter = filter;
      this.dragGain = gain;
    }

    _rand(min, max) {
      return min + Math.random() * (max - min);
    }

    _clampPan(v) {
      return Math.max(-0.68, Math.min(0.68, v));
    }

    _connectPan(node, pan) {
      const out = this._out();
      if (pan && typeof this.ctx.createStereoPanner === 'function') {
        const sp = this.ctx.createStereoPanner();
        sp.pan.setValueAtTime(this._clampPan(pan), this.ctx.currentTime);
        node.connect(sp);
        sp.connect(out);
      } else {
        node.connect(out);
      }
    }

    _playBurst(time, { freq, q, dur, gain, type = 'bandpass', buffer = null, pan = 0, attack = 0.0008, freqEnd = 0 }) {
      const ctx = this.ctx;
      const buf = buffer || this.noiseBuffer;
      const src = ctx.createBufferSource();
      src.buffer = buf;

      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.setValueAtTime(Math.max(120, freq), time);
      if (freqEnd > 0) {
        filter.frequency.exponentialRampToValueAtTime(Math.max(120, freqEnd), time + dur);
      }
      filter.Q.setValueAtTime(q, time);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(gain, time + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

      src.connect(filter);
      filter.connect(env);
      this._connectPan(env, pan);

      if (buf === this.crackImpulseBuffer) {
        src.start(time, 0, Math.min(dur + 0.015, buf.duration));
      } else {
        const maxOffset = Math.max(0.04, buf.duration - dur - 0.04);
        src.start(time, Math.random() * maxOffset, dur + 0.012);
      }
    }

    _playCrackSnap(time, { pitchScale = 1, gain = 0.36, pan = 0, crisp = 1 }) {
      this._playBurst(time, {
        freq: this._rand(3650, 6900) * pitchScale,
        q: this._rand(2.9, 6.2),
        dur: this._rand(0.014, 0.032),
        gain,
        attack: 0.00045,
        buffer: this.crackImpulseBuffer,
        pan,
      });

      this._playBurst(time, {
        freq: this._rand(1350, 2450) * pitchScale,
        q: this._rand(4.2, 7.6),
        dur: this._rand(0.02, 0.042),
        gain: gain * (0.48 + 0.26 * crisp),
        attack: 0.0007,
        buffer: this.noiseBuffer,
        pan,
      });
    }

    _playThump(time, fStart, fEnd, dur, gain, pan = 0) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(fStart, time);
      osc.frequency.exponentialRampToValueAtTime(fEnd, time + dur);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(gain, time + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

      osc.connect(env);
      this._connectPan(env, pan * 0.4);
      osc.start(time);
      osc.stop(time + dur + 0.02);
    }

    _playCreamSquish(time, gain, pitch = 1.0, pan = 0) {
      const ctx = this.ctx;

      const noise = ctx.createBufferSource();
      noise.buffer = this.pinkBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.setValueAtTime(2.5, time);
      bp.frequency.setValueAtTime(460 * pitch, time);
      bp.frequency.exponentialRampToValueAtTime(1160 * pitch, time + 0.042);
      bp.frequency.exponentialRampToValueAtTime(340 * pitch, time + 0.14);

      const nEnv = ctx.createGain();
      nEnv.gain.setValueAtTime(0.0001, time);
      nEnv.gain.linearRampToValueAtTime(gain * 0.7, time + 0.014);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, time + 0.15);

      noise.connect(bp);
      bp.connect(nEnv);
      this._connectPan(nEnv, pan);
      const maxOffset = Math.max(0.05, this.pinkBuffer.duration - 0.19);
      noise.start(time, Math.random() * maxOffset, 0.17);

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const base = this._rand(148, 198) * pitch;
      osc.frequency.setValueAtTime(base, time);
      osc.frequency.exponentialRampToValueAtTime(base * 1.52, time + 0.036);
      osc.frequency.exponentialRampToValueAtTime(base * 0.56, time + 0.13);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(gain * 0.68, time + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, time + 0.14);

      osc.connect(env);
      this._connectPan(env, pan * 0.5);
      osc.start(time);
      osc.stop(time + 0.155);
    }

    _playShellClick(time, freq, dur, gain, pan = 0) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, time);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.56, time + dur);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(gain, time + 0.0012);
      env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

      osc.connect(env);
      this._connectPan(env, pan);
      osc.start(time);
      osc.stop(time + dur + 0.015);
    }

    playStageTap(progress, isPostSquish = false, opts = {}) {
      if (!this._enabled) return;
      this.unlock();
      if (!this.ctx || !this.noiseBuffer || !this.pinkBuffer) return;

      const now = this.ctx.currentTime;
      const basePan = typeof opts.pan === 'number' ? this._clampPan(opts.pan) : 0;
      const localDmg = typeof opts.localDamage === 'number' ? Math.max(0, Math.min(1, opts.localDamage)) : progress;
      const combo = typeof opts.combo === 'number' ? Math.max(0, Math.min(1, opts.combo)) : 0;
      const zonePitch = typeof opts.zonePitch === 'number' ? opts.zonePitch : 1.0;
      const isPinch = Boolean(opts.isPinch);
      const isFinal = Boolean(opts.isFinal);
      const isOozeBeat = Boolean(opts.isOozeBeat);

      if (isPostSquish || (!isFinal && localDmg >= 0.72)) {
        this._playBurst(now, {
          freq: this._rand(900, 1520),
          q: 0.9,
          dur: 0.048,
          gain: isPinch ? 0.12 : 0.095,
          type: 'lowpass',
          buffer: this.pinkBuffer,
          pan: basePan,
        });
        this._playCreamSquish(now + 0.004, isPostSquish ? 0.24 : 0.20, this._rand(0.88, 1.15), basePan);
        this._playThump(now, 142, 46, 0.10, (isPinch ? 0.24 : 0.20) * (this.isIOS && this.hapticEnabled ? 1.15 : 1), basePan);
        if (Math.random() < (isPostSquish ? 0.42 : 0.62)) {
          this._playBurst(now + this._rand(0.015, 0.042), {
            freq: this._rand(3600, 5200),
            q: 5.8,
            dur: 0.014,
            gain: 0.052,
            buffer: this.crackImpulseBuffer,
            pan: basePan + this._rand(-0.22, 0.22),
          });
        }
        return;
      }

      const crisp = isFinal ? 1.0 : Math.max(0.45, 1.0 - localDmg * 0.65);
      const pitchScale = (1.08 - localDmg * 0.24) * zonePitch * (1 + combo * 0.12);

      // 1. 厚 PVC/EVA 袋即时触碰微响
      this._playBurst(now, {
        freq: this._rand(4200, 6200),
        q: 1.3,
        dur: 0.017,
        gain: isPinch ? 0.11 : 0.092,
        type: 'highpass',
        pan: basePan,
      });

      // 2. 0ms 干脆主“咔！”（双指夹捏触发左右立体声双咔）
      this._playCrackSnap(now, {
        pitchScale: pitchScale * this._rand(0.98, 1.02),
        gain: isFinal ? 0.60 : (0.44 + 0.10 * crisp + combo * 0.04),
        pan: isPinch ? this._clampPan(basePan - 0.16) : basePan,
        crisp,
      });
      if (isPinch && !isFinal) {
        this._playCrackSnap(now + 0.010, {
          pitchScale: pitchScale * this._rand(0.92, 1.12),
          gain: 0.36 + 0.08 * crisp,
          pan: this._clampPan(basePan + 0.24),
          crisp,
        });
      }

      if (localDmg <= 0.68 || isFinal) {
        this._playShellClick(now, this._rand(2100, 3200) * pitchScale, 0.025, 0.078 * crisp, basePan);
      }

      // 3. 连锁细碎裂纹传播
      const chainCount = isFinal
        ? 12
        : (isOozeBeat ? 7 : Math.floor(this._rand(4, 6) + combo * 2 + (isPinch ? 2 : 0)));
      let tAcc = 0.008;
      for (let i = 0; i < chainCount; i++) {
        tAcc += isFinal
          ? this._rand(0.012, 0.03)
          : this._rand(0.009, 0.022) * (1 + i * 0.13);
        const shardPan = isFinal
          ? this._clampPan(-0.55 + (i / chainCount) * 1.1 + this._rand(-0.18, 0.18))
          : this._clampPan(basePan + this._rand(-0.32, 0.32));
        const shardGain = (isFinal ? 0.36 : 0.28 + combo * 0.03) * Math.pow(0.84, i) * this._rand(0.75, 1.18);
        const shardPitch = pitchScale * this._rand(0.84, 1.26);

        if (i % 2 === 0 || localDmg < 0.28) {
          this._playCrackSnap(now + tAcc, {
            pitchScale: shardPitch,
            gain: shardGain,
            pan: shardPan,
            crisp,
          });
        } else {
          this._playBurst(now + tAcc, {
            freq: this._rand(2500, 6800) * shardPitch,
            q: this._rand(4.0, 8.2),
            dur: this._rand(0.013, 0.032),
            gain: shardGain * 0.85,
            attack: 0.0005,
            buffer: i % 3 === 1 ? this.crackImpulseBuffer : this.noiseBuffer,
            pan: shardPan,
          });
        }
      }

      // 4. 0ms 贴指低频瞬态（iPhone 听觉震感补偿）
      this._playThump(
        now,
        isFinal ? 228 : 196 - localDmg * 38,
        isFinal ? 46 : 54,
        isFinal ? 0.17 : 0.075,
        (isFinal ? 0.33 : 0.21) * (this.isIOS && this.hapticEnabled ? 1.18 : 1),
        basePan
      );

      // 5. 半裂/爆泥/终局：丝滑抹茶奶泥“噗叽”
      if (localDmg >= 0.26 || isOozeBeat || isFinal) {
        const creamGain = isFinal ? 0.29 : (isOozeBeat ? 0.21 : 0.10 + localDmg * 0.12);
        this._playCreamSquish(now + 0.015, creamGain, this._rand(0.92, 1.15), basePan);
      }
      if (isOozeBeat) {
        this._playCreamSquish(now + 0.068, 0.15, this._rand(1.16, 1.36), this._clampPan(basePan + this._rand(-0.2, 0.2)));
      }
      if (isFinal) {
        this._playCreamSquish(now + 0.085, 0.21, 1.02, this._clampPan(basePan - 0.2));
        this._playCreamSquish(now + 0.165, 0.17, 1.26, this._clampPan(basePan + 0.24));
        this._playCreamSquish(now + 0.245, 0.12, 1.46, basePan);
      }
    }

    /** 连续速度映射麻薯揉泥/划裂声（静止归零，无匀速节拍打点！） */
    updateDragVoice(active, speedNorm = 0, localDamage = 1, isPostSquish = false, pan = 0) {
      if (!this._enabled || !this.ctx || !active) {
        if (this.dragGain && this.ctx) {
          this.dragGain.gain.setTargetAtTime(0, this.ctx.currentTime, this._enabled ? 0.022 : 0.003);
        }
        this.dragActive = false;
        return;
      }
      this._ensureDragVoice();
      if (!this.dragGain || !this.dragFilter) return;

      const t = this.ctx.currentTime;
      const sp = Math.max(0, Math.min(1, speedNorm));
      const d = Math.max(0, Math.min(1, localDamage));
      const isSoft = isPostSquish || d >= 0.72;
      const cPan = this._clampPan(pan);

      const wob = Math.sin(t * 9.7) * 58 + Math.cos(t * 14.3) * 34;
      const targetFreq = isSoft
        ? Math.max(240, 340 + sp * 740 + wob)
        : Math.max(680, 1280 + sp * 1450 + wob * 2.2);
      const targetQ = isSoft ? (1.55 + sp * 0.7) : (2.1 + sp * 0.8);
      const targetGain = sp < 0.03 ? 0 : (isSoft ? (0.08 + sp * 0.22) : (0.055 + sp * 0.16));

      this.dragFilter.frequency.setTargetAtTime(targetFreq, t, 0.028);
      this.dragFilter.Q.setTargetAtTime(targetQ, t, 0.03);
      this.dragGain.gain.setTargetAtTime(targetGain, t, sp < 0.03 ? 0.025 : 0.018);
      if (this.dragPan) {
        this.dragPan.pan.setTargetAtTime(cPan, t, 0.025);
      }
      this.dragActive = sp >= 0.03;

      // 非均匀随机微屑/湿润小气泡（概率随拖速提高，绝无均匀 72ms 机械感！）
      const nowMs = performance.now();
      const minGap = isSoft ? this._rand(95, 190) : this._rand(52, 118);
      if (sp >= 0.16 && nowMs - this.lastPopAt >= minGap) {
        if (Math.random() < (0.35 + sp * 0.45)) {
          this.lastPopAt = nowMs;
          if (isSoft) {
            this._playBurst(t, {
              freq: this._rand(480, 1120) + sp * 320,
              freqEnd: this._rand(280, 560),
              q: this._rand(2.8, 4.4),
              dur: this._rand(0.032, 0.068),
              gain: (0.045 + sp * 0.06) * this._rand(0.7, 1.2),
              buffer: this.pinkBuffer,
              attack: 0.008,
              pan: cPan + this._rand(-0.18, 0.18),
            });
            if (Math.random() < 0.25) {
              this._playBurst(t + this._rand(0.008, 0.025), {
                freq: this._rand(3400, 5100),
                q: 6.0,
                dur: 0.013,
                gain: 0.038,
                buffer: this.crackImpulseBuffer,
                pan: cPan + this._rand(-0.2, 0.2),
              });
            }
          } else {
            this._playBurst(t, {
              freq: this._rand(3200, 6600) * (1.05 - d * 0.2),
              q: this._rand(4.8, 8.4),
              dur: this._rand(0.012, 0.024),
              gain: (0.075 + sp * 0.07) * this._rand(0.7, 1.25),
              buffer: this.crackImpulseBuffer,
              attack: 0.0005,
              pan: cPan + this._rand(-0.2, 0.2),
            });
          }
        }
      }
    }

    /** 兼容保留单次拖动接口 */
    playDragRub(localDamage, isPostSquish = false, pan = 0, speedNorm = 0.5) {
      this.updateDragVoice(true, speedNorm, localDamage, isPostSquish, pan);
    }

    /** 长按持续压扁时的柔和缓压/嘎吱声（低侵略性、材质真实） */
    playHoldCreep(localDamage, isPostSquish = false, pan = 0) {
      if (!this._enabled) return;
      this.unlock();
      if (!this.ctx || !this.pinkBuffer || !this.noiseBuffer) return;

      const now = this.ctx.currentTime;
      const d = Math.max(0, Math.min(1, localDamage));
      const cPan = this._clampPan(pan);
      const isSoft = isPostSquish || d >= 0.70;

      if (isSoft) {
        this._playBurst(now, {
          freq: this._rand(460, 790),
          freqEnd: 310,
          q: 1.9,
          dur: 0.095,
          gain: 0.068,
          buffer: this.pinkBuffer,
          attack: 0.018,
          pan: cPan,
        });
      } else {
        this._playBurst(now, {
          freq: this._rand(2800, 5600) * (1.05 - d * 0.18),
          q: this._rand(5.0, 8.2),
          dur: this._rand(0.012, 0.022),
          gain: this._rand(0.072, 0.115),
          buffer: this.crackImpulseBuffer,
          attack: 0.0005,
          pan: cPan + this._rand(-0.12, 0.12),
        });
        this._playBurst(now + 0.012, {
          freq: this._rand(580, 1080),
          freqEnd: 380,
          q: 1.8,
          dur: 0.068,
          gain: 0.052,
          buffer: this.pinkBuffer,
          attack: 0.012,
          pan: cPan,
        });
      }
    }

    /** 松手离指 PVC 轻剥与奶泥回气声（与按住时长 holdSec 联动） */
    playRelease(localDamage, isPostSquish = false, pan = 0, holdSec = 0.2) {
      this.updateDragVoice(false);
      if (!this._enabled) return;
      this.unlock();
      if (!this.ctx || !this.noiseBuffer || !this.pinkBuffer) return;

      const now = this.ctx.currentTime;
      const d = Math.max(0, Math.min(1, localDamage));
      const cPan = this._clampPan(pan);
      const lift = Math.min(1.4, 0.75 + holdSec * 0.9);

      this._playBurst(now, {
        freq: this._rand(2800, 4400),
        q: 1.6,
        dur: 0.022,
        gain: 0.042 * lift,
        type: 'highpass',
        pan: cPan,
      });

      if (!isPostSquish && d >= 0.06 && d < 0.72) {
        this._playBurst(now + 0.008, {
          freq: this._rand(2800, 5200) * (1.04 - d * 0.2),
          q: 6.0,
          dur: 0.016,
          gain: 0.072,
          buffer: this.crackImpulseBuffer,
          attack: 0.0006,
          pan: cPan,
        });
      } else if (isPostSquish || d >= 0.72) {
        this._playBurst(now + 0.006, {
          freq: this._rand(620, 980),
          freqEnd: 340,
          q: 2.0,
          dur: 0.082,
          gain: 0.068 * lift,
          buffer: this.pinkBuffer,
          attack: 0.012,
          pan: cPan,
        });
      }
    }

    playOutsideTap() {
      if (!this._enabled) return;
      this.unlock();
      if (!this.ctx || !this.noiseBuffer) return;
      this._playBurst(this.ctx.currentTime, { freq: 480, q: 0.7, dur: 0.024, gain: 0.042, type: 'lowpass' });
    }

    playReset() {
      this.updateDragVoice(false);
      if (!this._enabled) return;
      this.unlock();
      if (!this.ctx || !this.noiseBuffer) return;
      const now = this.ctx.currentTime;
      this._playShellClick(now, 620, 0.05, 0.058);
      this._playShellClick(now + 0.045, 920, 0.08, 0.058);
    }

    // 仅在受信任触摸手势内尝试一次 iOS Safari switch 控件微触（系统不保证必定发震）
    touchFeedback() {
      if (!this.hapticEnabled || !this.canSwitch || document.hidden) return;
      const now = performance.now();
      if (now - this.lastSwitchAt < 45) return;
      this.lastSwitchAt = now;
      if (!this.tickLabel) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.setAttribute('switch', '');
        input.tabIndex = -1;
        label.setAttribute('aria-hidden', 'true');
        label.style.cssText = 'position:fixed;top:0;left:-80px;width:1px;height:1px;overflow:hidden;pointer-events:none';
        label.append(input);
        document.body.append(label);
        this.tickLabel = label;
      }
      this.tickLabel.click();
    }

    triggerMicroHaptic(kind = 'drag') {
      if (performance.now() < this.busyUntil) return false;
      if (!this.hapticEnabled || !this.canVibrate) return false;
      const pattern = kind === 'release' ? [7] : [5];
      try {
        return navigator.vibrate(pattern);
      } catch {
        return false;
      }
    }

    /** 按下瞬间立即触发（不被旧 busyUntil 吞掉），区分硬壳脆震 / 软泥轻震 / 双指夹震 */
    triggerHaptic(progress, isPostSquish = false, opts = {}) {
      const localDmg = typeof opts.localDamage === 'number' ? Math.max(0, Math.min(1, opts.localDamage)) : progress;
      const isFinal = Boolean(opts.isFinal) && !isPostSquish;
      const isOozeBeat = Boolean(opts.isOozeBeat) && !isPostSquish;
      const isPinch = Boolean(opts.isPinch) && !isPostSquish;
      const isSoft = isPostSquish || (!isFinal && localDmg >= 0.72);

      const shakeAmp = isFinal ? 10.6 : isSoft ? (isPinch ? 3.8 : 2.8) : isOozeBeat ? 6.2 : (isPinch ? 6.0 : 4.2 + (1 - localDmg * 0.3) * 1.9);
      const squashAmp = isFinal ? 0.11 : isSoft ? 0.062 : isOozeBeat ? 0.075 : 0.045 + localDmg * 0.025;

      if (!this.hapticEnabled) {
        return { nativeTriggered: false, shakeAmp: 0, squashAmp };
      }

      let nativeTriggered = false;
      if (this.canVibrate) {
        let pattern;
        if (isFinal) pattern = [18, 16, 12, 14, 28, 20, 38];
        else if (isSoft) pattern = isPinch ? [11, 14, 9] : [10];
        else if (isPinch) pattern = [22, 14, 18];
        else if (isOozeBeat) pattern = [12, 15, 16, 16, 10];
        else if (localDmg <= 0.28) pattern = [22, 16, 11];
        else pattern = [16, 16, 10];

        try {
          nativeTriggered = navigator.vibrate(pattern);
          if (nativeTriggered) this.busyUntil = performance.now() + pattern.reduce((a, b) => a + b, 0);
        } catch {
          nativeTriggered = false;
        }
      }

      return { nativeTriggered, shakeAmp, squashAmp };
    }
  }

  global.CrispyAudioEngine = CrispyAudioEngine;
})(window);
