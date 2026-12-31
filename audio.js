/**
 * 脆皮草本仔 — Web Audio 分层 ASMR 拟音 & 按部位状态适配层
 * 新增：
 * - 根据落点局部破损度 localDamage (0..1) 真实区分音色与震感：
 *   完好硬绿壳 → 高亢干裂“咔嚓！”；半裂壳 → 脆片摩擦+“噗叽”；
 *   已塌扁软泥区（即使整只未完成！）→ 绵密奶油“噗叽”+偶发埋藏微碎响，绝不乱咔嚓
 * - 连击 combo (0..1) 微升调与连锁裂响加压，提升连按爆发爽感
 * - 终局总崩解波 12 颗立体声连锁脆爆 + 厚实多层奶油“噗叽”
 * 严格在用户首次手势内同步解锁 AudioContext，待机绝不自动出声。
 */
(function (global) {
  'use strict';

  class CrispyAudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.noiseBuffer = null;
      this.pinkBuffer = null;
      this.crackImpulseBuffer = null;
      this.enabled = true;
      this.hapticEnabled = true;
      this.canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
      this.isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints>1);
      this.canSwitch=this.isIOS && !this.canVibrate && 'switch' in document.createElement('input');
      this.busyUntil=0;
    }

    get enabled() { return this._enabled; }
    set enabled(on) {
      this._enabled = Boolean(on);
      if(!this.output) return;
      const t = this.ctx.currentTime, volume = this.output.gain;
      volume.cancelScheduledValues(t);
      volume.setTargetAtTime(this._enabled ? 0.9 : 0,t,.003);
    }
    unlock() {
      if(!this.enabled)return false;
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return false;
      if (!this.ctx) {
        try { this.ctx = new AudioCtx({latencyHint:'interactive'}); }
        catch { try {this.ctx = new AudioCtx()} catch {return false} }

        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(62, this.ctx.currentTime);
        hp.Q.setValueAtTime(0.7, this.ctx.currentTime);

        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-14, this.ctx.currentTime);
        comp.knee.setValueAtTime(16, this.ctx.currentTime);
        comp.ratio.setValueAtTime(6, this.ctx.currentTime);
        comp.attack.setValueAtTime(0.0025, this.ctx.currentTime);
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

      const pink = ctx.createBuffer(1, whiteLen, sr);
      const pData = pink.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < whiteLen; i++) {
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
      env.gain.linearRampToValueAtTime(gain, time + 0.0025);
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
      bp.Q.setValueAtTime(2.6, time);
      bp.frequency.setValueAtTime(480 * pitch, time);
      bp.frequency.exponentialRampToValueAtTime(1180 * pitch, time + 0.042);
      bp.frequency.exponentialRampToValueAtTime(350 * pitch, time + 0.14);

      const nEnv = ctx.createGain();
      nEnv.gain.setValueAtTime(0.0001, time);
      nEnv.gain.linearRampToValueAtTime(gain * 0.65, time + 0.015);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, time + 0.15);

      noise.connect(bp);
      bp.connect(nEnv);
      this._connectPan(nEnv, pan);
      const maxOffset = Math.max(0.05, this.pinkBuffer.duration - 0.19);
      noise.start(time, Math.random() * maxOffset, 0.17);

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const base = this._rand(150, 200) * pitch;
      osc.frequency.setValueAtTime(base, time);
      osc.frequency.exponentialRampToValueAtTime(base * 1.54, time + 0.036);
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

    /** 根据点击处局部破损度、分区厚薄、连击与双指夹捏播放真实分层拟音 */
    playStageTap(progress, isPostSquish = false, opts = {}) {
      if (!this.enabled) return;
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

      // 已成泥软区 / 终局手作袋：绝不假装咔嚓乱裂，只发绵密奶油噗叽 + 极细埋藏碎壳声
      if (isPostSquish || (!isFinal && localDmg >= 0.72)) {
        this._playBurst(now, {
          freq: this._rand(940, 1580),
          q: 0.9,
          dur: 0.046,
          gain: isPinch ? 0.11 : 0.09,
          type: 'lowpass',
          buffer: this.pinkBuffer,
          pan: basePan,
        });
        this._playCreamSquish(now + 0.005, isPostSquish ? 0.22 : 0.19, this._rand(0.88, 1.16), basePan);
        this._playThump(now, 138, 46, 0.10, isPinch ? 0.23 : 0.19, basePan);
        if (Math.random() < (isPostSquish ? 0.45 : 0.65)) {
          this._playBurst(now + this._rand(0.016, 0.042), {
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

      // 完好脆壳区 vs 半裂壳区：边角薄脆更清亮，躯干厚壳更醇厚饱满
      const crisp = isFinal ? 1.0 : Math.max(0.45, 1.0 - localDmg * 0.65);
      const pitchScale = (1.08 - localDmg * 0.24) * zonePitch * (1 + combo * 0.12);

      // 1. 厚 PVC/EVA 袋受力微蹭响
      this._playBurst(now, {
        freq: this._rand(4200, 6200),
        q: 1.3,
        dur: 0.018,
        gain: isPinch ? 0.105 : 0.088,
        type: 'highpass',
        pan: basePan,
      });

      // 2. 蛋壳级主断裂瞬态（0ms 干脆主“咔！”；双指夹捏触发左右立体声双咔）
      this._playCrackSnap(now + 0.001, {
        pitchScale: pitchScale * this._rand(0.98, 1.02),
        gain: isFinal ? 0.58 : (0.42 + 0.10 * crisp + combo * 0.04),
        pan: isPinch ? this._clampPan(basePan - 0.16) : basePan,
        crisp,
      });
      if (isPinch && !isFinal) {
        this._playCrackSnap(now + 0.011, {
          pitchScale: pitchScale * this._rand(0.92, 1.12),
          gain: 0.36 + 0.08 * crisp,
          pan: this._clampPan(basePan + 0.24),
          crisp,
        });
      }

      if (localDmg <= 0.68 || isFinal) {
        this._playShellClick(now, this._rand(2100, 3200) * pitchScale, 0.025, 0.075 * crisp, basePan);
      }

      // 3. 连锁细碎裂纹传播（双指 / 连击 / 总崩解更痛快）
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

      // 4. 短促贴指低频弹压体音
      this._playThump(
        now,
        isFinal ? 225 : 192 - localDmg * 38,
        isFinal ? 46 : 56,
        isFinal ? 0.17 : 0.072,
        (isFinal ? 0.31 : 0.19) * (this.isIOS && this.hapticEnabled ? 1.14 : 1),
        basePan
      );

      // 5. 半裂/爆泥/终局：丝滑抹茶奶泥“噗叽”涌出
      if (localDmg >= 0.26 || isOozeBeat || isFinal) {
        const creamGain = isFinal ? 0.28 : (isOozeBeat ? 0.20 : 0.09 + localDmg * 0.12);
        this._playCreamSquish(now + 0.016, creamGain, this._rand(0.92, 1.15), basePan);
      }
      if (isOozeBeat) {
        this._playCreamSquish(now + 0.068, 0.15, this._rand(1.16, 1.36), this._clampPan(basePan + this._rand(-0.2, 0.2)));
      }
      if (isFinal) {
        this._playCreamSquish(now + 0.085, 0.20, 1.02, this._clampPan(basePan - 0.2));
        this._playCreamSquish(now + 0.165, 0.16, 1.26, this._clampPan(basePan + 0.24));
        this._playCreamSquish(now + 0.245, 0.12, 1.46, basePan);
      }
    }

    /** 长按持续压扁时的细微嘎吱/挤压泥声（由调用方节流） */
    playHoldCreep(localDamage, isPostSquish = false, pan = 0) {
      if (!this.enabled) return;
      this.unlock();
      if (!this.ctx || !this.pinkBuffer || !this.noiseBuffer) return;

      const now = this.ctx.currentTime;
      const d = Math.max(0, Math.min(1, localDamage));
      const cPan = this._clampPan(pan);
      const isSoft = isPostSquish || d >= 0.70;

      if (isSoft) {
        this._playBurst(now, {
          freq: this._rand(520, 880),
          freqEnd: 360,
          q: 2.0,
          dur: 0.072,
          gain: 0.046,
          buffer: this.pinkBuffer,
          attack: 0.01,
          pan: cPan,
        });
      } else {
        this._playBurst(now, {
          freq: this._rand(2900, 5600) * (1.05 - d * 0.18),
          q: this._rand(5.0, 8.5),
          dur: this._rand(0.012, 0.022),
          gain: this._rand(0.075, 0.115),
          buffer: this.crackImpulseBuffer,
          attack: 0.0005,
          pan: cPan + this._rand(-0.12, 0.12),
        });
        this._playBurst(now + 0.012, {
          freq: this._rand(700, 1200),
          q: 1.8,
          dur: 0.042,
          gain: 0.036,
          buffer: this.pinkBuffer,
          attack: 0.006,
          pan: cPan,
        });
      }
    }

    /** 按住拖动时区分“划裂脆壳” vs “抹平软泥” */
    playDragRub(localDamage, isPostSquish = false, pan = 0) {
      if (!this.enabled) return;
      this.unlock();
      if (!this.ctx || !this.pinkBuffer || !this.noiseBuffer) return;

      const now = this.ctx.currentTime;
      const d = Math.max(0, Math.min(1, localDamage));
      const cPan = this._clampPan(pan);
      const isSoft = isPostSquish || d >= 0.72;

      this._playBurst(now, {
        freq: isSoft ? this._rand(680, 1220) : this._rand(2300, 4400),
        q: 1.5,
        dur: isSoft ? 0.046 : 0.034,
        gain: isSoft ? 0.056 : 0.044,
        buffer: this.pinkBuffer,
        pan: cPan,
        attack: 0.004,
      });

      if (!isSoft) {
        this._playBurst(now + this._rand(0.004, 0.018), {
          freq: this._rand(3900, 6900) * (1.06 - d * 0.2),
          q: this._rand(4.8, 8.2),
          dur: this._rand(0.012, 0.022),
          gain: this._rand(0.09, 0.14),
          buffer: this.crackImpulseBuffer,
          attack: 0.00045,
          pan: cPan + this._rand(-0.14, 0.14),
        });
      }
    }

    /** 松手离指微反馈 */
    playRelease(localDamage, isPostSquish = false, pan = 0) {
      if (!this.enabled) return;
      this.unlock();
      if (!this.ctx || !this.noiseBuffer) return;

      const now = this.ctx.currentTime;
      const d = Math.max(0, Math.min(1, localDamage));
      const cPan = this._clampPan(pan);

      this._playBurst(now, {
        freq: this._rand(3200, 4800),
        q: 1.8,
        dur: 0.018,
        gain: 0.036,
        type: 'highpass',
        pan: cPan,
      });

      if (!isPostSquish && d >= 0.06 && d < 0.72) {
        this._playBurst(now + 0.008, {
          freq: this._rand(2800, 5200) * (1.04 - d * 0.2),
          q: 6.2,
          dur: 0.016,
          gain: 0.075,
          buffer: this.crackImpulseBuffer,
          attack: 0.0006,
          pan: cPan,
        });
      } else if (isPostSquish || d >= 0.72) {
        this._playBurst(now + 0.006, {
          freq: this._rand(650, 1020),
          freqEnd: 380,
          q: 2.2,
          dur: 0.056,
          gain: 0.048,
          buffer: this.pinkBuffer,
          attack: 0.006,
          pan: cPan,
        });
      }
    }

    playOutsideTap() {
      if (!this.enabled) return;
      this.unlock();
      if (!this.ctx || !this.noiseBuffer) return;
      this._playBurst(this.ctx.currentTime, { freq: 480, q: 0.7, dur: 0.024, gain: 0.042, type: 'lowpass' });
    }

    playReset() {
      if (!this.enabled) return;
      this.unlock();
      if (!this.ctx || !this.noiseBuffer) return;
      const now = this.ctx.currentTime;
      this._playShellClick(now, 620, 0.05, 0.058);
      this._playShellClick(now + 0.045, 920, 0.08, 0.058);
    }

    // Only called in a trusted touch release or when enabling feedback.
    // Safari may provide a single switch tick. It has no guaranteed motor API.
    touchFeedback(){
      if(!this.hapticEnabled || !this.canSwitch || document.hidden) return;
      if(!this.tickLabel){
        const label=document.createElement('label'), input=document.createElement('input');
        input.type='checkbox';
        input.setAttribute('switch','');
        input.tabIndex=-1;
        label.setAttribute('aria-hidden','true');
        label.style.cssText='position:fixed;top:0;left:-80px;width:1px;height:1px;overflow:hidden;pointer-events:none';
        label.append(input);
        document.body.append(label);
        this.tickLabel=label;
      }
      this.tickLabel.click();
    }

    triggerMicroHaptic(kind = 'drag') {
      if(performance.now()<this.busyUntil)return false;
      if (!this.hapticEnabled || !this.canVibrate) return false;
      const pattern = kind === 'release' ? [6] : [5];
      try {
        return navigator.vibrate(pattern);
      } catch {
        return false;
      }
    }

    /** 根据局部破损度与双指夹捏区分硬壳脆震 vs 软泥轻震 */
    triggerHaptic(progress, isPostSquish = false, opts = {}) {
      const localDmg = typeof opts.localDamage === 'number' ? Math.max(0, Math.min(1, opts.localDamage)) : progress;
      const isFinal = Boolean(opts.isFinal) && !isPostSquish;
      const isOozeBeat = Boolean(opts.isOozeBeat) && !isPostSquish;
      const isPinch = Boolean(opts.isPinch) && !isPostSquish;
      const isSoft = isPostSquish || (!isFinal && localDmg >= 0.72);

      const shakeAmp = isFinal ? 10.2 : isSoft ? (isPinch ? 3.2 : 2.4) : isOozeBeat ? 5.8 : (isPinch ? 5.6 : 3.6 + (1 - localDmg * 0.3) * 1.8);
      const squashAmp = isFinal ? 0.11 : isSoft ? 0.055 : isOozeBeat ? 0.072 : 0.042 + localDmg * 0.025;

      if (!this.hapticEnabled) {
        return { nativeTriggered: false, shakeAmp: 0, squashAmp };
      }

      let nativeTriggered = false;
      if (this.canVibrate) {
        let pattern;
        if (isFinal) pattern = [18, 16, 12, 14, 28, 20, 38];
        else if (isSoft) pattern = isPinch ? [10, 14, 8] : [9];
        else if (isPinch) pattern = [24, 14, 18];
        else if (isOozeBeat) pattern = [11, 16, 16, 18, 10];
        else if (localDmg <= 0.28) pattern = [24, 17, 12];
        else pattern = [17, 17, 10];

        try {
          nativeTriggered = navigator.vibrate(pattern);
          if(nativeTriggered) this.busyUntil=performance.now()+pattern.reduce((a,b)=>a+b,0);
        } catch {
          nativeTriggered = false;
        }
      }

      return { nativeTriggered, shakeAmp, squashAmp };
    }
  }

  global.CrispyAudioEngine = CrispyAudioEngine;
})(window);
