/**
 * 脆皮草本仔 · 实时触感精修引擎 (v2 / matcha10)
 * 基于 matcha8 实测反馈精修：
 * 1. 「捏扁」物理光照与形变重构：
 *    - 对齐摄影棚右上主光方向（袋影朝左下），用解析 3D 法线明暗替代灰白雾面晕影，彻底去掉放大镜气泡感与白粉笔裂纹
 *    - 脆壳期紧实脆凹、软泥期横向摊扁+柔光外缘微鼓，并随损伤度引入渐进微扁形变（uSquash）与外轮廓微胖过渡
 *    - 终局揉泥轨迹改用单层真高斯柔笔刷 + 温和推挤位移 + 强保护笑脸与 Herb 白字，杜绝胶囊双圈轮廓与字体拉扯
 * 2. 随机捏成泥节奏：每轮独立加权抽取隐藏目标（最少 17 下且稀有 ~2%，主体 21–31 下自然波动，35 下硬封顶），
 *    同点连戳比分散捏略耐压但仍随机；六段表情随本轮节奏自适应推进，稳现蚊香晕眼
 * 3. 修复保护区 pointerup 误建 AudioContext 与终局拖痕归零后多余帧上传；保留全部已确认边界与零剧透 UI
 */
(function () {
  'use strict';

  const W = 960;
  const H = 1280;
  const DW = 480;
  const DH = 640;
  const TW = 240;
  const TH = 320;
  const MAX_DENTS = 8;

  // 锁定硬边界：最少 17 下（稀有触发）、最多 35 下（硬封顶）；每轮加权随机目标成泥次数
  const COLLAPSE_COVERAGE = 0.66;
  const MIN_TAPS_TO_COLLAPSE = 17;
  const MAX_TAPS_FALLBACK = 35;

  // 17 下概率 2%（稀有爽脆爆破），主体分布 21–31 下，期望 ~25.7 下，35 下 4%（叠加同点耐压兜底）
  const TARGET_TAPS_WEIGHTS = [
    [17, 2], [18, 3], [19, 4], [20, 5], [21, 6],
    [22, 7], [23, 8], [24, 8], [25, 8], [26, 8],
    [27, 7], [28, 6], [29, 5], [30, 5], [31, 4],
    [32, 4], [33, 3], [34, 3], [35, 4],
  ];
  const TARGET_TAPS_TOTAL_W = TARGET_TAPS_WEIGHTS.reduce((s, [, w]) => s + w, 0);

  function rollTargetTaps() {
    let r = Math.random() * TARGET_TAPS_TOTAL_W;
    for (const [taps, w] of TARGET_TAPS_WEIGHTS) {
      r -= w;
      if (r <= 0) return taps;
    }
    return MAX_TAPS_FALLBACK;
  }

  // 透明 PVC/EVA 自封袋内部点击热区（960x1280 坐标系）
  const POUCH = { x1: 100, y1: 184, x2: 858, y2: 1102 };

  // 五官 & 白字保护区（保证表情和 Herb 早期清晰可爱，绝不糊脸/重字）
  const FACE_SAFE = { cx: 480, cy: 650, rx: 135, ry: 102 };
  const TEXT_SAFE = { cx: 466, cy: 809, rx: 92, ry: 39 };
  const FACE_EXPR = { cx: 480, cy: 642, rx: 128, ry: 108 };

  const shell = new Uint8Array(W * H);
  const hitDist = new Uint8Array(W * H);
  const COVERAGE_CELLS = [];

  function buildHitMap(source) {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    g.drawImage(source, 0, 0);
    const data = g.getImageData(0, 0, W, H).data;
    for (let y = 309; y < 1035; y++) {
      for (let x = 246; x < 708; x++) {
        const n = y * W + x;
        const i = n * 4;
        if (data[i + 1] - data[i] > 9 && data[i + 1] - data[i + 2] > 24 && !isInsideSafeZone(x, y)) {
          shell[n] = 1;
          if (x % 16 === 8 && y % 16 === 8) COVERAGE_CELLS.push({ x, y, frac: 0, crush: 0, knead: 0 });
        }
      }
    }

    // 预计算 8 邻域连续距离场（3px/步 → 78 约等于 26px），同时用于 shader 外扩软边与 14px 胖指命中容差
    for (let i = 0; i < hitDist.length; i++) hitDist[i] = shell[i] ? 0 : 78;
    for (let y = 300; y < 1060; y++) {
      for (let x = 200; x < 760; x++) {
        const i = y * W + x;
        hitDist[i] = Math.min(hitDist[i], 3 + hitDist[i - 1], 3 + hitDist[i - W], 4 + hitDist[i - W - 1], 4 + hitDist[i - W + 1]);
      }
    }
    for (let y = 1059; y >= 300; y--) {
      for (let x = 759; x >= 200; x--) {
        const i = y * W + x;
        hitDist[i] = Math.min(hitDist[i], 3 + hitDist[i + 1], 3 + hitDist[i + W], 4 + hitDist[i + W - 1], 4 + hitDist[i + W + 1]);
      }
    }

    if (webgl) {
      for (let i = 0; i < hitDist.length; i++) data[i * 4 + 3] = 255 * clamp(1 - hitDist[i] / 78, 0, 1);
      const gl = webgl.gl;
      gl.bindTexture(gl.TEXTURE_2D, textures[0]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer));
    }
    c.width = c.height = 1;
  }

  const STORAGE_KEY = 'crispy-herb-stats-v1';

  const STAGES = [
    { src: 'assets/stage-00.jpg', mood: '开心待捏', dot: '#6bb940' },       // 0: 完整光滑壳 + 开心脸
    { src: 'assets/stage-01.jpg', mood: '哇！裂了', dot: '#74bf47' },       // 1: 惊讶 O 脸
    { src: 'assets/stage-02.jpg', mood: '咔嚓咔嚓', dot: '#7ec44e' },       // 2: 预加载留存
    { src: 'assets/stage-03.jpg', mood: '委屈撇嘴', dot: '#8cc250' },       // 3: 委屈撇嘴脸
    { src: 'assets/stage-04.jpg', mood: '挤出抹茶泥啦！', dot: '#94be52' }, // 4: 预加载留存
    { src: 'assets/stage-06.jpg', mood: '紧绷鼓腮 > <', dot: '#7eb243' },   // 5: 大片分离薄壳源 + > < 脸
    { src: 'assets/stage-08.jpg', mood: '晕乎乎啦', dot: '#68a63c' },       // 6: 晕眼 o 脸
    { src: 'assets/stage-09.jpg', mood: '字都裂开啦！', dot: '#5a9933' },   // 7: 崩解过渡源
    { src: 'assets/stage-10.jpg', mood: '幸福成泥啦', dot: '#4d8a2a' },     // 8: 真实抹茶奶泥源 + 微笑 Herb
  ];

  // 六段表情节奏（按本轮随机目标归一化，无论 17 / 26 / 35 下都稳现 00→01→03→06→08 蚊香眼→10 微笑）
  const EXPR_SEQUENCE = [
    { stageIdx: 0, at: 0.00 },
    { stageIdx: 1, at: 0.01 },
    { stageIdx: 3, at: 0.28 },
    { stageIdx: 5, at: 0.54 },
    { stageIdx: 6, at: 0.76 },
  ];

  const VERDICT_BADGES = {
    fast: '脆皮爆破手',
    normal: '丝滑揉泥派',
    slow: '慢享脆壳家',
  };

  const VERDICT_COMMENTS = {
    fast: ['手速炸裂，一顿猛捏', '脆响连击，解压拉满'],
    normal: ['抹茶奶绿，软到粘手', '咔嚓噗叽，刚刚好'],
    slow: ['轻手轻脚，慢享脆响', '舍不得捏扁的草本仔'],
  };

  const els = {
    app: document.getElementById('app'),
    canvas: document.getElementById('game-canvas'),
    moodChip: document.getElementById('mood-chip'),
    moodDot: document.getElementById('mood-dot'),
    moodText: document.getElementById('mood-text'),
    stageTitle: document.getElementById('stage-title'),
    idleHint: document.getElementById('idle-hint'),
    progressPill: document.getElementById('progress-pill'),
    tapCount: document.getElementById('tap-count'),
    verdictOverlay: document.getElementById('verdict-overlay'),
    verdictBadge: document.getElementById('verdict-badge'),
    verdictCount: document.getElementById('verdict-count'),
    verdictComment: document.getElementById('verdict-comment'),
    verdictRecord: document.getElementById('verdict-record'),
    btnNext: document.getElementById('btn-next'),
    btnSound: document.getElementById('btn-sound'),
    btnHaptic: document.getElementById('btn-haptic'),
    btnReset: document.getElementById('btn-reset'),
    loadingMask: document.getElementById('loading-mask'),
    toast: document.getElementById('toast'),
  };

  const audio = new window.CrispyAudioEngine();

  // ---------------- WebGL 局部压扁 + 连贯揉泥推挤拖痕 + 表情解耦着色器 ----------------
  const VERT_SRC = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = vec2((aPos.x + 1.0) * 0.5, (1.0 - aPos.y) * 0.5);
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const FRAG_SRC = `
    precision highp float;
    varying vec2 vUv;

    uniform sampler2D uBaseTex;       // 0: stage-00 完好光滑壳
    uniform sampler2D uFlakeTex;      // 1: stage-06 大片分离薄壳
    uniform sampler2D uFinalTex;      // 2: stage-10 真实抹茶奶泥 + 微笑 Herb
    uniform sampler2D uFacePrevTex;   // 3: 上一表情帧
    uniform sampler2D uFaceCurrTex;   // 4: 当前表情帧
    uniform sampler2D uDamageTex;     // 5: 阶段中=损伤场(R压扁/G碎裂/B揉匀)；终局后复用=揉泥拖痕(R沟槽/G前推X/B前推Y)
    uniform sampler2D uCrackTex;      // 6: 极细蛋壳级程序脆纹
    uniform sampler2D uCollapseTex;   // 7: stage-09 崩解过渡帧

    uniform float uFaceMix;
    uniform float uCollapse;          // 0..1 酥脆总崩解波进度
    uniform vec2 uCollapseOrigin;
    uniform float uCoverage;
    uniform float uSquash;            // 0..1 渐进全局微扁形变（越捏越扁、越宽，固定袋边与笑脸比例）
    uniform float uSquashBounce;      // 崩解完成瞬间柔和回弹
    uniform vec2 uRes;
    uniform vec4 uPouch;
    uniform vec4 uFaceExpr;
    uniform float uBreath;
    uniform float uSheenPos;
    uniform vec2 uShake;
    uniform float uPostMode;          // 0=破壳阶段，1=终局手作袋模式
    uniform float uUseTrail;          // 1=TEXTURE5 当前绑定的是连贯揉泥拖痕 uTrailTex

    uniform vec4 uDentPos[${MAX_DENTS}];
    uniform vec4 uDentData[${MAX_DENTS}];
    uniform vec2 uDentDir[${MAX_DENTS}]; // 指腹实时推动方向（生成前方隆起泥脊！）

    float pouchMask(vec2 uv) {
      float mx = smoothstep(uPouch.x, uPouch.x + 0.045, uv.x) * (1.0 - smoothstep(uPouch.z - 0.045, uPouch.z, uv.x));
      float my = smoothstep(uPouch.y + 0.045, uPouch.y + 0.095, uv.y) * (1.0 - smoothstep(uPouch.w - 0.045, uPouch.w, uv.y));
      return clamp(mx * my, 0.0, 1.0);
    }

    float greenShellGate(vec3 c) {
      float gr = smoothstep(0.038, 0.095, c.g - c.r);
      float gb = smoothstep(0.10, 0.21, c.g - c.b);
      float lum = smoothstep(0.10, 0.22, c.g) * (1.0 - smoothstep(0.89, 0.96, c.g));
      return gr * gb * lum;
    }

    void main() {
      float aspect = uRes.x / uRes.y;
      float inside = pouchMask(vUv);
      vec2 baseUv = vUv + uShake * inside;

      // 摄影棚右上主光方向（UV 空间 +x 向右、+y 向下，故指向光源为 (0.48, -0.68, 0.80)）
      vec3 keyLight = normalize(vec3(0.48, -0.68, 0.80));
      float baseNdL = keyLight.z;

      vec2 center = vec2(0.5, 0.54);
      vec2 uv = baseUv - (baseUv - center) * (uBreath * inside);

      // 渐进全局“越捏越扁”形变（仅作用于袋内本体，四周热压边与夹链完全不动，脸与白字保持比例不扭曲）
      vec2 bodyPivot = vec2(0.50, 0.62);
      float squashAmt = uSquash * (1.0 - smoothstep(0.18, 0.78, uCollapse)) * inside;
      float bounceAmt = uSquashBounce * inside;
      vec2 sqRel = uv - bodyPivot;
      // 对脸和白字区减弱局部拉伸，让脸只温和下沉、不压扁五官
      float fCenterKeep = 1.0 - smoothstep(0.75, 1.25, length((uv * uRes - vec2(480.0, 650.0)) / vec2(148.0, 118.0)));
      float hCenterKeep = 1.0 - smoothstep(0.82, 1.22, length((uv * uRes - vec2(466.0, 809.0)) / vec2(105.0, 48.0)));
      float centerScaleDamp = 1.0 - max(fCenterKeep * 0.78, hCenterKeep * 0.85);
      // 向上略压矮、向左右略摊宽（真实软壳受压守恒感），并伴随崩解落定 Q 弹回稳
      float sqY = -sqRel.y * (squashAmt * 0.056 + bounceAmt * 0.052) * centerScaleDamp - squashAmt * 0.008;
      float sqX = -sqRel.x * (squashAmt * 0.068 + bounceAmt * 0.044) * centerScaleDamp;
      // 下压时顶部叶帽略比脚底多沉一点，产生重力坐实感
      float topWeight = smoothstep(0.82, 0.28, uv.y);
      sqY -= squashAmt * 0.011 * topWeight * (1.0 - fCenterKeep * 0.5);
      uv += vec2(sqX, sqY);

      // 保护脸部与 Herb 白字（终局按 stage-10 散开后的完整 H e r b 范围与圆润笑脸严护，绝不扭曲变形）
      vec2 fRad = mix(vec2(136.0, 103.0), vec2(148.0, 115.0), uUseTrail);
      float fProtect = 1.0 - smoothstep(0.86, 1.12, length((uv * uRes - vec2(480.0, mix(650.0, 646.0, uUseTrail))) / fRad));
      vec2 herbCenter = mix(vec2(466.0, 809.0), vec2(468.0, 822.0), uUseTrail) / uRes;
      vec2 herbRad = mix(vec2(102.0, 46.0), vec2(170.0, 64.0), uUseTrail) / uRes;
      vec2 herbNorm = (uv - herbCenter) / herbRad;
      float hProtect = 1.0 - smoothstep(0.84, 1.16, length(herbNorm));
      float keepCenter = clamp(1.0 - max(fProtect, hProtect), 0.0, 1.0);

      // 1. 塑性微外推（仅破壳阶段 TEXTURE5 = uDamageTex 时读取）
      vec2 plasticOff = vec2(0.0);
      if (uUseTrail < 0.5) {
        vec2 dStep = vec2(18.0 / uRes.x, 18.0 / uRes.y);
        float rL = texture2D(uDamageTex, uv - vec2(dStep.x, 0.0)).r;
        float rR = texture2D(uDamageTex, uv + vec2(dStep.x, 0.0)).r;
        float rU = texture2D(uDamageTex, uv - vec2(0.0, dStep.y)).r;
        float rD = texture2D(uDamageTex, uv + vec2(0.0, dStep.y)).r;
        vec2 plasticGrad = vec2(rR - rL, rD - rU);
        float plasticWeight = (1.0 - uCollapse * 0.88) * inside * keepCenter;
        plasticOff = plasticGrad * (0.015 * plasticWeight);
        plasticOff *= inversesqrt(1.0 + dot(plasticOff, plasticOff) * 14000.0);
      }

      // 2. 实时多指“真压扁”形变 + 解析 3D 法线光照（告别放大镜凸包与灰白雾面！）
      vec2 totalOffset = plasticOff;
      vec2 heightGrad = vec2(0.0);
      float rawAO = 0.0;
      float rawContact = 0.0;
      float rawSnap = 0.0;
      float globalSoft = clamp(uCoverage * 0.85 + uPostMode, 0.0, 1.0);

      for (int i = 0; i < ${MAX_DENTS}; i++) {
        vec4 dp = uDentPos[i];
        vec4 dd = uDentData[i];
        float radius = dd.x;
        float depth = dd.y;
        float contact = dd.z;
        float snapFlash = dp.z;
        float dentSoft = clamp(dp.w, 0.0, 1.0);
        if (depth <= 0.001 && contact <= 0.001 && snapFlash <= 0.001) continue;

        vec2 diff = baseUv - dp.xy;
        vec2 metric = vec2(diff.x * aspect, diff.y);
        float dist = length(metric);
        float rn = dist / max(0.001, radius);

        if (rn < 2.0) {
          vec2 dirN = metric / max(0.0005, dist);
          float wIn = depth * inside;

          // 脆壳期：紧凑清晰的浅脆凹；软泥期：宽扁平底掌印 + 柔和外鼓泥圈（体积守恒）
          float core = exp(-rn * rn * mix(2.75, 1.95, dentSoft));
          float ring = exp(-pow((rn - mix(0.84, 0.94, dentSoft)) / mix(0.28, 0.36, dentSoft), 2.0));
          float dispK = mix(0.145, 0.215, dentSoft) * wIn;
          // 轻微横向摊宽（X > Y）强化“被按扁”而非“圆形透镜放大”
          float radialEnvelope = mix(core * 0.72 + ring * 0.58, core * 0.55 + ring * 0.82, dentSoft);
          totalOffset -= vec2(diff.x * 1.18, diff.y * 0.82) * (dispK * radialEnvelope);

          // 凹坑高度场解析径向导数 dh/dr：内壁上升（凹陷）→ 外鼓泥圈顶峰 → 平缓落回 0
          float pitSlope = 2.0 * rn * mix(2.2, 1.55, dentSoft) * exp(-rn * rn * mix(2.3, 1.7, dentSoft));
          float bulgeSlope = -((rn - mix(0.86, 0.98, dentSoft)) / mix(0.09, 0.14, dentSoft)) * ring * mix(0.26, 0.44, dentSoft);
          float dhdr = (pitSlope * mix(0.75, 0.92, dentSoft) + bulgeSlope) * wIn;
          heightGrad += dirN * dhdr;

          // 中心柔和接触闭塞阴影（暗化进真实抹茶深色，绝不加灰白雾！）
          float pitFloor = 1.0 - smoothstep(0.05, mix(0.90, 1.08, dentSoft), rn);
          rawAO += pitFloor * wIn * mix(0.68, 0.92, dentSoft);
          rawContact += exp(-rn * rn * 3.0) * contact * inside;
          rawSnap += exp(-rn * rn * 2.8) * snapFlash * inside;

          // 指腹滑动方向前方推挤出的奶油隆起脊（无圆章无撕裂）
          vec2 vel = uDentDir[i];
          float vLen = length(vel);
          if (vLen > 0.03 && dentSoft > 0.45) {
            vec2 vUnit = vel / vLen;
            float ahead = max(0.0, dot(dirN, vUnit));
            float mEnv = min(1.0, vLen);
            float ridge = exp(-pow((rn - 0.86) / 0.34, 2.0)) * ahead * mEnv;
            float rSlope = -((rn - 0.86) / 0.115) * ridge * 0.55 * wIn;
            heightGrad += dirN * rSlope;
            totalOffset -= vUnit * (ridge * 0.0085 * wIn);
          }
        }
      }

      // 3. 终局单层高斯揉泥轨迹（丝滑凹槽 + 柔和法线受光，强护 Herb 白字绝不扭曲）
      float trailAO = 0.0;
      if (uUseTrail > 0.5) {
        vec4 tr = texture2D(uDamageTex, uv);
        float tMask = (1.0 - fProtect * 0.97) * (1.0 - hProtect * 0.52) * inside;
        float tUvMask = (1.0 - fProtect * 0.98) * (1.0 - hProtect * 0.92) * inside;
        float trailDepth = tr.a * tMask;
        if (trailDepth > 0.006) {
          vec2 tPx = vec2(3.6 / uRes.x, 3.6 / uRes.y);
          float tL = texture2D(uDamageTex, uv - vec2(tPx.x, 0.0)).a;
          float tR = texture2D(uDamageTex, uv + vec2(tPx.x, 0.0)).a;
          float tU = texture2D(uDamageTex, uv - vec2(0.0, tPx.y)).a;
          float tD = texture2D(uDamageTex, uv + vec2(0.0, tPx.y)).a;
          float tUL = texture2D(uDamageTex, uv + vec2(-tPx.x, -tPx.y)).a;
          float tUR = texture2D(uDamageTex, uv + vec2(tPx.x, -tPx.y)).a;
          float tDL = texture2D(uDamageTex, uv + vec2(-tPx.x, tPx.y)).a;
          float tDR = texture2D(uDamageTex, uv + vec2(tPx.x, tPx.y)).a;
          // 8 邻域 Sobel 平滑梯度，彻底消灭胶囊硬边轮廓
          vec2 tGrad = vec2(
            (tR * 2.0 + tUR + tDR) - (tL * 2.0 + tUL + tDL),
            (tD * 2.0 + tDL + tDR) - (tU * 2.0 + tUL + tUR)
          ) * 0.25;
          totalOffset += tGrad * (0.015 * tUvMask);
          // 凹槽越深 height 越低，故 heightGrad = -tGrad
          heightGrad -= tGrad * (2.65 * tMask);
          trailAO = clamp(trailDepth * 0.42, 0.0, 0.28);
        }
      }

      // 终局保护笑脸不歪斜；Herb 白字全字区强护不拉扯，仅随周围泥面极微柔晃
      totalOffset *= (1.0 - 0.98 * fProtect) * (1.0 - (uUseTrail > 0.5 ? 0.96 : 0.80) * hProtect);
      totalOffset *= inversesqrt(1.0 + dot(totalOffset, totalOffset) * 520.0);

      vec2 sampleUv = clamp(uv + totalOffset, 0.0, 1.0);

      vec3 col;
      if (uUseTrail > 0.5) {
        col = texture2D(uFinalTex, sampleUv).rgb;
      } else {
        vec4 dmg = texture2D(uDamageTex, sampleUv);
        dmg.rgb *= keepCenter;
        float crush = dmg.r;
        float frac  = dmg.g;
        float knead = dmg.b;

        vec4 baseSample = texture2D(uBaseTex, sampleUv);
        vec3 colBase  = baseSample.rgb;
        vec3 colFlake = texture2D(uFlakeTex, sampleUv).rgb;
        vec3 colFinal = texture2D(uFinalTex, sampleUv).rgb;
        col = colBase;

        // 4. 局部递进揭壳（严贴角色绿壳轮廓，杜绝细手指/脚丫往外溢出灰绿模糊泥晕！）
        if (uCollapse < 0.999 && (crush > 0.001 || frac > 0.001)) {
          float baseShell = greenShellGate(colBase);
          float bodyReach = smoothstep(0.0, 0.85, baseSample.a);
          float finalShell = smoothstep(-0.014, 0.026, colFinal.g - colFinal.r) * smoothstep(0.032, 0.112, colFinal.g - colFinal.b);
          vec2 xy = sampleUv * uRes;
          float wordBand = smoothstep(756.0, 777.0, xy.y) * (1.0 - smoothstep(866.0, 886.0, xy.y))
                         * (1.0 - smoothstep(150.0, 178.0, abs(xy.x - 468.0)));
          float fillLetter = wordBand * (1.0 - smoothstep(0.080, 0.15, colFinal.g - colFinal.b));
          finalShell = max(finalShell, fillLetter);

          float nEdge = sin(sampleUv.x * 78.0 + sampleUv.y * 46.0) * 0.04
                      + cos(sampleUv.x * 124.0 - sampleUv.y * 88.0) * 0.028;
          float fPert = frac + nEdge;

          // 酥片层保持更久、过渡更丰富，避免第 4 下就变成光滑大色块
          float flakeMask = smoothstep(0.22, 0.52, fPert) * baseShell * inside * keepCenter;
          float outerAllow = mix(0.14, 0.44, smoothstep(0.55, 0.95, uSquash));
          float wingReach = mix(baseShell, max(baseShell, bodyReach), outerAllow) * smoothstep(0.68, 0.98, fPert) * finalShell;
          float seam = smoothstep(0.28, 0.44, frac) * smoothstep(0.22, 0.41, fPert) * 0.36 * baseShell * finalShell;
          float mudMask = clamp(max(seam, wingReach), 0.0, 1.0) * inside * (1.0 - max(fProtect, hProtect));

          if (flakeMask > 0.002) {
            col = mix(col, colFlake, flakeMask);
            vec2 fStep = vec2(2.4 / uRes.x, 2.4 / uRes.y);
            float gL = texture2D(uDamageTex, sampleUv - vec2(fStep.x, 0.0)).g;
            float gR = texture2D(uDamageTex, sampleUv + vec2(fStep.x, 0.0)).g;
            float gU = texture2D(uDamageTex, sampleUv - vec2(0.0, fStep.y)).g;
            float gD = texture2D(uDamageTex, sampleUv + vec2(0.0, fStep.y)).g;
            float edgeBand = clamp((abs(gR - gL) + abs(gD - gU)) * 2.2, 0.0, 1.0) * baseShell * inside * (1.0 - mudMask * 0.55);
            vec2 fDir = vec2(gR - gL, gD - gU);
            float fLit = clamp(dot(fDir, keyLight.xy) * 2.5, -1.0, 1.0);
            col *= (1.0 - edgeBand * 0.22 * max(0.0, -fLit + 0.35));
            col += vec3(0.92, 0.98, 0.84) * edgeBand * 0.09 * max(0.0, fLit);
          }

          if (mudMask > 0.002) {
            float deep = smoothstep(0.70, 0.98, frac);
            vec3 cream = vec3(0.69, 0.77, 0.49) * (0.86 + 0.18 * colFinal.g);
            vec3 marbledMud = mix(colFinal, cream, max(fillLetter, deep * (0.14 + 0.24 * knead)));
            col = mix(col, marbledMud, mudMask);
          }

          // 压过的脆壳局部留下自然哑光微暗压痕（不发灰不发白！）
          float flatStay = crush * baseShell * (1.0 - uCollapse * 0.85) * inside;
          col *= mix(vec3(1.0), vec3(0.935, 0.955, 0.91), flatStay * 0.32);
        }

        // 5. 极细蛋壳级程序脆纹（自然抹茶夹心浅绿 + 柔和内阴影，告别刺眼白粉笔刮痕！）
        float crackFade = (1.0 - smoothstep(0.68, 0.96, frac)) * (1.0 - smoothstep(0.15, 0.65, uCollapse));
        if (crackFade > 0.004 && frac > 0.003) {
          float cCenter = texture2D(uCrackTex, sampleUv).a;
          vec2 cPx = vec2(1.8 / uRes.x, 1.8 / uRes.y);
          float cL = texture2D(uCrackTex, sampleUv - vec2(cPx.x, 0.0)).a;
          float cR = texture2D(uCrackTex, sampleUv + vec2(cPx.x, 0.0)).a;
          float cU = texture2D(uCrackTex, sampleUv - vec2(0.0, cPx.y)).a;
          float cD = texture2D(uCrackTex, sampleUv + vec2(0.0, cPx.y)).a;
          float cNbr = max(max(cL, cR), max(cU, cD));

          if (cCenter > 0.015 || cNbr > 0.015) {
            float shellGate = greenShellGate(col) * keepCenter;
            float stress = clamp(rawAO * 0.62 + rawSnap * 0.85 + crush * 0.32, 0.0, 1.0);
            float cAlpha = clamp(max(cCenter, cNbr * (0.28 + 0.30 * stress)), 0.0, 1.0) * crackFade * shellGate * inside;

            if (cAlpha > 0.004) {
              float edgeGrad = clamp(abs(cR - cL) + abs(cD - cU), 0.0, 1.0) * crackFade * shellGate * inside;
              vec2 cDir = vec2(cR - cL, cD - cU);
              float cLit = clamp(dot(cDir, keyLight.xy), -1.0, 1.0);
              vec3 creamGap = vec3(0.69, 0.77, 0.48);
              float innerCore = smoothstep(0.18, 0.72, cCenter) * crackFade * shellGate * inside;
              float rimGroove = smoothstep(0.02, 0.28, cCenter) * (1.0 - innerCore) * crackFade * shellGate * inside;
              col *= (1.0 - rimGroove * 0.34);
              col = mix(col, mix(col * 0.48, creamGap, 0.76), innerCore * (0.76 + 0.20 * stress));
              col *= (1.0 - edgeGrad * 0.32 * max(0.0, -cLit + 0.28));
              col += vec3(0.92, 0.98, 0.85) * edgeGrad * (0.12 + 0.14 * stress) * max(0.0, cLit);
            }
          }
        }

        // 5.5 临近崩解时悄悄浮现 stage-09 两侧外摊的软泥肩部轮廓（丝滑过渡“越捏越扁”）
        if (uSquash > 0.56 && uCollapse < 0.02) {
          float preSpread = smoothstep(0.56, 1.0, uSquash) * 0.38 * inside * keepCenter;
          vec3 colPreSpread = texture2D(uCollapseTex, sampleUv).rgb;
          float preMask = smoothstep(0.02, 0.10, colPreSpread.g - colPreSpread.b) * preSpread * (0.35 + 0.65 * clamp(frac, 0.0, 1.0));
          col = mix(col, colPreSpread, preMask);
        }

        // 6. 表情独立柔边合成（00→01→03→06→08）
        if (uCollapse < 0.98) {
          vec2 fn = (sampleUv - uFaceExpr.xy) / uFaceExpr.zw;
          float fDist = length(fn);
          float faceMask = 1.0 - smoothstep(0.79, 1.04, fDist);
          if (faceMask > 0.002) {
            vec3 facePrev = texture2D(uFacePrevTex, sampleUv).rgb;
            vec3 faceCurr = texture2D(uFaceCurrTex, sampleUv).rgb;
            vec3 faceCol = mix(facePrev, faceCurr, smoothstep(0.28, 0.72, uFaceMix));
            float skinKeep = 1.0 - smoothstep(0.18, 0.58, greenShellGate(faceCol));
            col = mix(col, faceCol, faceMask * skinKeep);
          }
        }

        // 7. 0.52s 酥脆总崩解有机波浪
        if (uCollapse > 0.002) {
          vec2 cDiff = (vUv - uCollapseOrigin);
          cDiff.x *= aspect;
          float dist = length(cDiff);
          float ang = atan(cDiff.y, cDiff.x + 0.000001);
          float wobble = 0.045 * sin(ang * 5.0 + 1.2) + 0.03 * cos(ang * 9.0 - 0.7);
          float front = uCollapse * 1.48;
          float waveMid   = 1.0 - smoothstep(front - 0.14, front + 0.04, dist + wobble);
          float waveFinal = 1.0 - smoothstep(front - 0.30, front - 0.04, dist + wobble);

          vec3 colPreFinal = texture2D(uCollapseTex, sampleUv).rgb;
          float guard = max(fProtect, hProtect);
          float arrival = smoothstep(0.27, 0.34, uCollapse);
          vec3 colWave = mix(colPreFinal, colFinal, waveFinal);
          colWave = mix(colWave, colFinal, guard);
          waveMid = mix(waveMid, arrival, guard);
          col = mix(col, colWave, max(waveMid, smoothstep(0.72, 1.0, uCollapse)));
        }
      }

      // 8. 仅对角色壳体/软泥/五官材质施加解析 3D 法线明暗与柔和深色 AO，严绝空袋白底上出现悬浮灰阴影圆环！
      float chroma = max(col.g - col.b, col.r - col.b);
      float matMask = smoothstep(0.022, 0.088, chroma);
      vec2 gMasked = heightGrad * matMask;
      float gMag2 = dot(gMasked, gMasked);
      if (gMag2 > 0.00002) {
        vec2 gSoft = gMasked * inversesqrt(1.0 + gMag2 * 0.45);
        vec3 nrm = normalize(vec3(-gSoft.x * 0.72, -gSoft.y * 0.72, 1.0));
        float dLit = dot(nrm, keyLight) - baseNdL;
        // 向光侧柔和奶油高光，背光侧自然抹茶凹槽阴影
        float shade = clamp(dLit * 0.42, -0.20, 0.13);
        float spec = pow(max(0.0, dot(reflect(-keyLight, nrm), vec3(0.0, 0.0, 1.0))), 20.0) - pow(baseNdL, 20.0);
        col *= (1.0 + min(0.0, shade));
        col += vec3(0.95, 0.99, 0.88) * (max(0.0, shade * 0.62) + clamp(spec * 0.075, 0.0, 0.048));
      }

      float valleyAO = clamp((1.0 - exp(-rawAO * 0.72)) * (0.125 + 0.045 * globalSoft) + trailAO * 0.34, 0.0, 0.21) * matMask;
      col *= mix(vec3(1.0), vec3(0.79, 0.84, 0.71), valleyAO);
      // 指尖接触透明袋面的极微弱干净反光（不浑浊、不留灰晕）
      col = mix(col, vec3(0.99, 0.995, 0.985), min(0.075, rawContact * (0.068 * matMask + 0.018 * (1.0 - matMask))));

      // 待机 PVC 袋极柔和斜向扫光
      if (uSheenPos > -1.0 && inside > 0.01) {
        float diag = (vUv.x * 0.85 + vUv.y * 0.55) - uSheenPos;
        float sheen = exp(-diag * diag * 52.0) * 0.065 * inside;
        col += vec3(1.0) * sheen;
      }

      // 固定四周热压边与顶部夹链拉条，永不破漏
      float sleeve = smoothstep(0.0, 0.96, inside);
      gl_FragColor = vec4(mix(texture2D(uBaseTex, vUv).rgb, col, sleeve), 1.0);
    }
  `;

  function initWebGL(canvas) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: false });
    if (!gl) return null;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error(gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    }

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return null;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(prog));
      return null;
    }
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uniforms = {
      baseTex: gl.getUniformLocation(prog, 'uBaseTex'),
      flakeTex: gl.getUniformLocation(prog, 'uFlakeTex'),
      finalTex: gl.getUniformLocation(prog, 'uFinalTex'),
      facePrevTex: gl.getUniformLocation(prog, 'uFacePrevTex'),
      faceCurrTex: gl.getUniformLocation(prog, 'uFaceCurrTex'),
      damageTex: gl.getUniformLocation(prog, 'uDamageTex'),
      crackTex: gl.getUniformLocation(prog, 'uCrackTex'),
      collapseTex: gl.getUniformLocation(prog, 'uCollapseTex'),
      faceMix: gl.getUniformLocation(prog, 'uFaceMix'),
      collapse: gl.getUniformLocation(prog, 'uCollapse'),
      collapseOrigin: gl.getUniformLocation(prog, 'uCollapseOrigin'),
      coverage: gl.getUniformLocation(prog, 'uCoverage'),
      squash: gl.getUniformLocation(prog, 'uSquash'),
      squashBounce: gl.getUniformLocation(prog, 'uSquashBounce'),
      res: gl.getUniformLocation(prog, 'uRes'),
      pouch: gl.getUniformLocation(prog, 'uPouch'),
      faceExpr: gl.getUniformLocation(prog, 'uFaceExpr'),
      breath: gl.getUniformLocation(prog, 'uBreath'),
      sheenPos: gl.getUniformLocation(prog, 'uSheenPos'),
      shake: gl.getUniformLocation(prog, 'uShake'),
      postMode: gl.getUniformLocation(prog, 'uPostMode'),
      useTrail: gl.getUniformLocation(prog, 'uUseTrail'),
      dentPos: gl.getUniformLocation(prog, 'uDentPos'),
      dentData: gl.getUniformLocation(prog, 'uDentData'),
      dentDir: gl.getUniformLocation(prog, 'uDentDir'),
    };

    gl.uniform1i(uniforms.baseTex, 0);
    gl.uniform1i(uniforms.flakeTex, 1);
    gl.uniform1i(uniforms.finalTex, 2);
    gl.uniform1i(uniforms.facePrevTex, 3);
    gl.uniform1i(uniforms.faceCurrTex, 4);
    gl.uniform1i(uniforms.damageTex, 5);
    gl.uniform1i(uniforms.crackTex, 6);
    gl.uniform1i(uniforms.collapseTex, 7);
    gl.uniform2f(uniforms.res, W, H);
    gl.uniform4f(uniforms.pouch, POUCH.x1 / W, POUCH.y1 / H, POUCH.x2 / W, POUCH.y2 / H);
    gl.uniform4f(uniforms.faceExpr, FACE_EXPR.cx / W, FACE_EXPR.cy / H, FACE_EXPR.rx / W, FACE_EXPR.ry / H);

    return { gl, uniforms };
  }

  function createTexture(gl, source) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return tex;
  }

  const webgl = initWebGL(els.canvas);
  const ctx2d = webgl ? null : els.canvas.getContext('2d');
  const textures = [];
  const images = [];

  const damageCanvas = document.createElement('canvas');
  damageCanvas.width = DW;
  damageCanvas.height = DH;
  const damageCtx = damageCanvas.getContext('2d', { willReadFrequently: false });
  const damageTex = webgl ? createTexture(webgl.gl, damageCanvas) : null;

  const crackCanvas = document.createElement('canvas');
  crackCanvas.width = W;
  crackCanvas.height = H;
  const crackCtx = crackCanvas.getContext('2d');
  const crackTex = webgl ? createTexture(webgl.gl, crackCanvas) : null;

  // 连贯麻薯揉泥轨迹画布（240×320，终局复用 TEXTURE5，零额外纹理单元开销！）
  const trailCanvas = document.createElement('canvas');
  trailCanvas.width = TW;
  trailCanvas.height = TH;
  const trailCtx = trailCanvas.getContext('2d');
  const trailTex = webgl ? createTexture(webgl.gl, trailCanvas) : null;
  let trailEnergy = 0;
  let trailDirty = false;

  let layerDirty = true;
  let flatLayer;
  function renderFlat(shX, shY) {
    const g = ctx2d;
    if (!flatLayer) {
      flatLayer = document.createElement('canvas');
      flatLayer.width = DW;
      flatLayer.height = DH;
    }
    if (layerDirty) {
      const layer = flatLayer.getContext('2d');
      const rgba = damageCtx.getImageData(0, 0, DW, DH);
      const a = rgba.data;
      layer.drawImage(images[0], 0, 0, DW, DH);
      function mask(image, lo, hi) {
        const m = damageCtx.createImageData(DW, DH);
        for (let y = 154; y < 518; y++) {
          for (let x = 122; x < 355; x++) {
            const i = (y * DW + x) * 4;
            if (shell[2 * y * W + x * 2]) {
              const word = image === images[8]
                ? clamp((Math.abs(x - 234) - 74) / 15, 0, 1) + clamp((Math.abs(y - 411) - 22) / 12, 0, 1)
                : 1;
              m.data[i + 3] = 255 * Math.min(1, word) * clamp((a[i + 1] - lo) / (hi - lo), 0, 1);
            }
          }
        }
        scratch.width = DW;
        scratch.height = DH;
        crop.putImageData(m, 0, 0);
        crop.globalCompositeOperation = 'source-in';
        crop.drawImage(image, 0, 0, DW, DH);
        layer.drawImage(scratch, 0, 0);
      }
      mask(images[5], 63, 150);
      mask(images[8], 105, 212);
      mask(crackCanvas, 0, 36);
      layerDirty = false;
    }
    g.save();
    g.fillStyle = '#f8f8f8';
    g.fillRect(0, 0, W, H);
    g.translate(shX, shY);
    g.drawImage(flatLayer, 0, 0, W, H);
    g.save();
    g.beginPath();
    g.ellipse(FACE_EXPR.cx, FACE_EXPR.cy, FACE_EXPR.rx, FACE_EXPR.ry, 0, 0, Math.PI * 2);
    g.clip();
    g.drawImage(images[state.faceCurrStage], 0, 0, W, H);
    g.restore();
    if (state.collapse > 0) {
      g.globalAlpha = state.collapse;
      g.drawImage(images[8], 0, 0, W, H);
      g.globalAlpha = 1;
    }
    for (const d of dents) {
      if (d.depth > 0.01) {
        const x = d.x * W;
        const y = d.y * H;
        const r = d.radius * W * 0.56;
        const grad = g.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, 'rgba(50,62,22,' + (0.28 * d.depth) + ')');
        grad.addColorStop(1, 'rgba(50,62,22,0)');
        g.fillStyle = grad;
        g.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }
    g.restore();
  }

  const dirty = new Map();
  const scratch = document.createElement('canvas');
  const crop = scratch.getContext('2d');

  function invalidate(tex, source, x = 0, y = 0, radius = Infinity) {
    if (!webgl) { layerDirty = true; return; }
    const box = dirty.get(tex) || { source, l: source.width, t: source.height, r: 0, b: 0 };
    box.l = Math.max(0, Math.min(box.l, Math.floor(x - radius)));
    box.t = Math.max(0, Math.min(box.t, Math.floor(y - radius)));
    box.r = Math.min(source.width, Math.max(box.r, Math.ceil(x + radius)));
    box.b = Math.min(source.height, Math.max(box.b, Math.ceil(y + radius)));
    dirty.set(tex, box);
  }

  function flushTextures() {
    const gl = webgl.gl;
    for (const [tex, { source, l, t, r, b }] of dirty) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      let image = source;
      if (r - l < source.width || b - t < source.height) {
        if (scratch.width !== r - l) scratch.width = r - l;
        if (scratch.height !== b - t) scratch.height = b - t;
        crop.globalCompositeOperation = 'copy';
        crop.drawImage(source, l, t, r - l, b - t, 0, 0, r - l, b - t);
        image = scratch;
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, l, t, gl.RGBA, gl.UNSIGNED_BYTE, image);
    }
    dirty.clear();
  }

  function clearTrail() {
    trailCtx.clearRect(0, 0, TW, TH);
    trailEnergy = 0;
    trailDirty = false;
    if (webgl && trailTex) {
      const gl = webgl.gl;
      gl.bindTexture(gl.TEXTURE_2D, trailTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, trailCanvas);
    }
  }

  /** 单层平滑径向高斯笔刷绘制连续麻薯揉泥沟槽（告别双圈胶囊硬边轮廓与字体撕裂！） */
  function stampTrailSegment(u0, v0, u1, v1, strength = 0.65) {
    if (reducedMotion) return;
    const x0 = u0 * TW;
    const y0 = v0 * TH;
    const x1 = u1 * TW;
    const y1 = v1 * TH;
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / 3.5));
    const r = 24;
    const stepAlpha = clamp((0.26 * strength) / (1 + Math.min(steps, 4) * 0.18), 0.08, 0.24);

    trailCtx.save();
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = x0 + (x1 - x0) * t;
      const y = y0 + (y1 - y0) * t;
      const g = trailCtx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0.0, `rgba(255,255,255,${stepAlpha.toFixed(3)})`);
      g.addColorStop(0.38, `rgba(255,255,255,${(stepAlpha * 0.62).toFixed(3)})`);
      g.addColorStop(0.72, `rgba(255,255,255,${(stepAlpha * 0.18).toFixed(3)})`);
      g.addColorStop(1.0, 'rgba(255,255,255,0)');
      trailCtx.fillStyle = g;
      trailCtx.beginPath();
      trailCtx.arc(x, y, r, 0, Math.PI * 2);
      trailCtx.fill();
    }
    trailCtx.restore();

    trailEnergy = Math.min(1.0, Math.max(trailEnergy, 0.90));
    trailDirty = true;
  }

  function decayTrail(dt) {
    if (trailEnergy <= 0.004) return;
    // 约 1.25–1.4s 自然平滑抚平并彻底停止上传，杜绝静止多余重绘
    const fade = Math.min(0.24, dt * 2.6);
    trailCtx.save();
    trailCtx.globalCompositeOperation = 'destination-out';
    trailCtx.fillStyle = `rgba(0,0,0,${fade.toFixed(3)})`;
    trailCtx.fillRect(0, 0, TW, TH);
    trailCtx.restore();
    trailEnergy *= Math.exp(-dt * 2.95);
    if (trailEnergy <= 0.018) {
      trailCtx.clearRect(0, 0, TW, TH);
      trailEnergy = 0;
    }
    trailDirty = true;
  }

  const dents = Array.from({ length: MAX_DENTS }, () => ({
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    radius: 0.15,
    depth: 0,
    targetDepth: 0,
    peakDepth: 0,
    vel: 0,
    contact: 0,
    residual: 0,
    held: false,
    birth: 0,
    snapDelay: 0,
    snapFlash: 0,
    snapped: true,
    softnessAtBirth: 0,
    isSoftZone: false,
    outside: false,
    silent: false,
    lastMoveAt: 0,
    lastDragCrackAt: 0,
    lastDragStampAt: 0,
    lastHoldPulseAt: 0,
    lastDragU: 0,
    lastDragV: 0,
    lastTrailU: 0,
    lastTrailV: 0,
    speedNorm: 0,
  }));
  let nextDentIdx = 0;
  const activeDents = new Map();

  const reducedMotion = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let rafId = null;

  const dentPosArr = new Float32Array(MAX_DENTS * 4);
  const dentDataArr = new Float32Array(MAX_DENTS * 4);
  const dentDirArr = new Float32Array(MAX_DENTS * 2);

  const state = {
    ready: false,
    phase: 'idle',
    tapCount: 0,
    targetTaps: 26,
    sameSpotCap: 30,
    coverage: 0,
    squash: 0,
    squashTarget: 0,
    squashVel: 0,
    squashBounce: 0,
    facePrevStage: 0,
    faceCurrStage: 0,
    faceMix: 1,
    collapse: 0,
    collapseActive: false,
    collapseStart: 0,
    collapseOriginX: 0.5,
    collapseOriginY: 0.5,
    crackStamps: 0,
    firstTapTime: 0,
    lastTapTime: 0,
    combo: 0,
    verdictTimer: null,
    verdictUnlockedAt: 0,
    toastTimer: null,
    bumpTimer: null,
    moodCrackTimer: null,
    shakeTime: 0,
    shakeDur: 0.11,
    shakeAmp: 0,
    shakeDirX: 0,
    shakeDirY: 1,
    pulse: null,
  };

  function setPhase(nextPhase) {
    state.phase = nextPhase;
    if (els.app) els.app.dataset.phase = nextPhase;
  }

  function readStats() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return { rounds: 0, minTaps: null, maxTaps: null };
  }

  function recordRound(taps) {
    const s = readStats();
    s.rounds += 1;
    s.minTaps = s.minTaps === null ? taps : Math.min(s.minTaps, taps);
    s.maxTaps = s.maxTaps === null ? taps : Math.max(s.maxTaps, taps);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch {}
    return s;
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to load ' + src));
      img.src = src;
    });
  }

  function isInsidePouchUv(u, v) {
    const px = u * W;
    const py = v * H;
    return px >= POUCH.x1 && px <= POUCH.x2 && py >= POUCH.y1 + 60 && py <= POUCH.y2;
  }

  function inEllipse(x, y, e) {
    const nx = (x - e.cx) / e.rx;
    const ny = (y - e.cy) / e.ry;
    return nx * nx + ny * ny < 1;
  }

  function isInsideSafeZone(x, y) {
    if (inEllipse(x, y, FACE_SAFE)) return true;
    if (inEllipse(x, y, TEXT_SAFE)) return true;
    return false;
  }

  // 使用连续欧氏距离场（<=42 约等于 14px 全方向容差），覆盖纤细手指/叶尖/脚尖且不误触空袋
  function isNearBody(x, y) {
    if (isInsideSafeZone(x, y)) return false;
    const ix = clamp(Math.round(x), 0, W - 1);
    const iy = clamp(Math.round(y), 0, H - 1);
    return hitDist[iy * W + ix] <= 42;
  }

  function getZoneProfile(px, py) {
    const isExtremity =
      py < 435 ||
      py > 872 ||
      px < 372 ||
      px > 596 ||
      Math.abs(px - 492) > 108;
    if (isExtremity) {
      return {
        isEdge: true,
        pitch: 1.09,
        snapDelay: 0.008,
        fracMult: 1.24,
        crushMult: 1.28,
        radiusBoost: 6,
      };
    }
    return {
      isEdge: false,
      pitch: 0.94,
      snapDelay: 0.018,
      fracMult: 0.96,
      crushMult: 1.04,
      radiusBoost: 12,
    };
  }

  function sampleLocalDamageAt(px, py) {
    let wSum = 0;
    let fracSum = 0;
    let crushSum = 0;
    let kneadSum = 0;
    for (const c of COVERAGE_CELLS) {
      const dist = Math.hypot(c.x - px, c.y - py);
      if (dist < 105) {
        const w = Math.exp(-(dist * dist) / (30 * 30));
        wSum += w;
        fracSum += c.frac * w;
        crushSum += c.crush * w;
        kneadSum += c.knead * w;
      }
    }
    if (wSum < 0.01) return { frac: 0, crush: 0, knead: 0 };
    return {
      frac: clamp(fracSum / wSum, 0, 1),
      crush: clamp(crushSum / wSum, 0, 1),
      knead: clamp(kneadSum / wSum, 0, 1),
    };
  }

  function applyLocalCrush(px, py, radius, addFrac, addCrush, addKnead, isDrag = false) {
    let totalFrac = 0;
    const r2 = radius * radius;
    for (const c of COVERAGE_CELLS) {
      const d2 = (c.x - px) ** 2 + (c.y - py) ** 2;
      if (d2 < r2 * 1.45) {
        const fall = Math.exp(-d2 / (r2 * 0.62));
        c.crush = clamp(c.crush + addCrush * fall, 0, 1);
        c.frac = clamp(c.frac + addFrac * fall, 0, 1);
        if (c.frac >= 0.65) {
          c.knead = clamp(c.knead + addKnead * fall, 0, 1);
        }
      }
      totalFrac += Math.min(1, c.frac * 1.12);
    }
    state.coverage = clamp(totalFrac / Math.max(1, COVERAGE_CELLS.length), 0, 1);

    const scaleX = DW / W;
    const scaleY = DH / H;
    const dx = px * scaleX;
    const dy = py * scaleY;
    const dr = radius * scaleX;

    const rVal = Math.round(clamp(addCrush, 0, 1) * 255);
    const gVal = Math.round(clamp(addFrac, 0, 1) * 255);
    const bVal = Math.round(clamp(addKnead, 0, 1) * 255);

    const drawOrganicSplat = (cx, cy, rad) => {
      const steps = 28;
      const p1 = rand(0, 6.283);
      const p2 = rand(0, 6.283);
      const p3 = rand(0, 6.283);
      damageCtx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const wob = 1 + 0.055 * Math.sin(a * 3 + p1) + 0.038 * Math.cos(a * 5 + p2) + 0.019 * Math.sin(a * 7 + p3);
        const sx = cx + Math.cos(a) * rad * wob;
        const sy = cy + Math.sin(a) * rad * wob * 0.94;
        if (i === 0) damageCtx.moveTo(sx, sy);
        else damageCtx.lineTo(sx, sy);
      }
      damageCtx.closePath();
    };

    damageCtx.save();
    damageCtx.globalCompositeOperation = 'lighter';
    drawOrganicSplat(dx, dy, dr * (isDrag ? 1.07 : 1.15));
    const grad = damageCtx.createRadialGradient(dx, dy, dr * 0.12, dx, dy, dr * 1.075);
    grad.addColorStop(0.0, `rgb(${rVal}, ${gVal}, ${bVal})`);
    grad.addColorStop(0.55, `rgb(${Math.round(rVal * 0.85)}, ${Math.round(gVal * 0.82)}, ${Math.round(bVal * 0.72)})`);
    grad.addColorStop(1.0, 'rgb(0, 0, 0)');
    damageCtx.fillStyle = grad;
    damageCtx.fill();
    damageCtx.restore();

    invalidate(damageTex, damageCanvas, dx, dy, dr * 1.42 + 2);
  }

  function showToast(msg, ms = 2500) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, ms);
  }

  function flashMoodCrack() {
    els.moodChip.classList.add('is-crack');
    clearTimeout(state.moodCrackTimer);
    state.moodCrackTimer = setTimeout(() => {
      els.moodChip.classList.remove('is-crack');
    }, 170);
  }

  function bumpProgressPill() {
    els.progressPill.classList.remove('is-bump');
    void els.progressPill.offsetWidth;
    els.progressPill.classList.add('is-bump');
    clearTimeout(state.bumpTimer);
    state.bumpTimer = setTimeout(() => {
      els.progressPill.classList.remove('is-bump');
    }, 145);
  }

  function updateMood(idx, pop = false) {
    const info = STAGES[idx] || STAGES[0];
    els.moodText.textContent = info.mood;
    els.moodDot.style.backgroundColor = info.dot;
    if (pop) {
      els.moodChip.classList.remove('is-pop');
      void els.moodChip.offsetWidth;
      els.moodChip.classList.add('is-pop');
      setTimeout(() => els.moodChip.classList.remove('is-pop'), 210);
    }
  }

  // 统一随机成泥判定：最少 17 下（稀有 ~2%）、最多 35 下（硬封顶）；同点略耐压但同样具备随机性
  function shouldCollapse() {
    if (state.tapCount < MIN_TAPS_TO_COLLAPSE) return false;
    if (state.tapCount >= MAX_TAPS_FALLBACK) return true;
    if (state.tapCount < state.targetTaps) return false;
    const slack = clamp((state.tapCount - state.targetTaps) / 6, 0, 1);
    const neededCov = Math.max(0.22, COLLAPSE_COVERAGE * (1 - slack * 0.68));
    return state.coverage >= neededCov || state.tapCount >= state.sameSpotCap;
  }

  function refreshSquashTarget() {
    if (reducedMotion || state.phase === 'idle') {
      state.squashTarget = 0;
      return;
    }
    const target = Math.max(MIN_TAPS_TO_COLLAPSE, state.targetTaps || MAX_TAPS_FALLBACK);
    const p = clamp(Math.max(state.coverage * 0.72, state.tapCount / target), 0, 1);
    state.squashTarget = clamp(p * p * 0.35 + p * 0.65, 0, 1);
  }

  // 六段表情全覆盖：自适应每轮隐藏目标（17/26/35 下均稳现 stage-08 蚊香晕眼且单调不回退）
  function getExprStageForProgress(coverage, tapCount) {
    if (tapCount <= 0) return 0;
    const target = Math.max(MIN_TAPS_TO_COLLAPSE, state.targetTaps || MAX_TAPS_FALLBACK);
    const paced = tapCount / target;
    const metric = Math.min(tapCount * 0.14, Math.max(coverage * 0.65, paced));
    let best = 1;
    for (let i = 1; i < EXPR_SEQUENCE.length; i++) {
      if (metric >= EXPR_SEQUENCE[i].at) best = EXPR_SEQUENCE[i].stageIdx;
    }
    return Math.max(state.faceCurrStage, best);
  }

  function clearDents() {
    for (const d of dents) {
      d.depth = 0;
      d.targetDepth = 0;
      d.peakDepth = 0;
      d.vel = 0;
      d.vx = 0;
      d.vy = 0;
      d.contact = 0;
      d.residual = 0;
      d.held = false;
      d.silent = false;
      d.snapDelay = 0;
      d.snapFlash = 0;
      d.snapped = true;
      d.isSoftZone = false;
      d.speedNorm = 0;
    }
    activeDents.clear();
    els.canvas.classList.remove('is-pressing');
  }

  function clearDamage() {
    damageCtx.clearRect(0, 0, DW, DH);
    for (const c of COVERAGE_CELLS) {
      c.frac = 0;
      c.crush = 0;
      c.knead = 0;
    }
    state.coverage = 0;
    invalidate(damageTex, damageCanvas);
  }

  function clearCracks() {
    crackCtx.clearRect(0, 0, W, H);
    state.crackStamps = 0;
    invalidate(crackTex, crackCanvas);
  }

  function strokeHairlineBranch(c, startX, startY, angle, totalLen, startWidth, maxDepth) {
    const segs = Math.max(3, Math.round(totalLen / 9));
    let x = startX;
    let y = startY;
    let a = angle;
    const step = totalLen / segs;

    c.lineCap = 'round';
    c.lineJoin = 'round';

    for (let i = 0; i < segs; i++) {
      const t = i / segs;
      a += rand(-0.46, 0.46) * (0.65 + t * 0.45);
      const len = step * rand(0.76, 1.24);
      const nx = x + Math.cos(a) * len;
      const ny = y + Math.sin(a) * len;

      const w = Math.max(0.6, startWidth * (1 - t * 0.72));
      const alpha = Math.max(0.38, 0.99 - t * 0.42);
      c.strokeStyle = `rgba(255,255,255,${alpha.toFixed(2)})`;
      c.lineWidth = w;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(nx, ny);
      c.stroke();

      if (maxDepth > 0 && i >= 1 && i < segs - 1 && Math.random() < 0.38) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const forkAngle = a + side * rand(0.45, 1.08);
        strokeHairlineBranch(
          c,
          nx,
          ny,
          forkAngle,
          totalLen * rand(0.30, 0.50),
          Math.max(0.62, w * 0.8),
          maxDepth - 1
        );
      }

      x = nx;
      y = ny;
      if (!isNearBody(x, y) || isInsideSafeZone(x, y)) break;
    }
  }

  function stampHairlineCrack(tapX, tapY, localFrac, combo = 0, isMicro = false) {
    if (state.crackStamps >= 44) return false;
    if (!isNearBody(tapX, tapY) || isInsideSafeZone(tapX, tapY)) return false;

    crackCtx.save();
    if (!isMicro) {
      crackCtx.fillStyle = 'rgba(255,255,255,0.98)';
      crackCtx.beginPath();
      crackCtx.ellipse(tapX, tapY, rand(2.1, 3.1), rand(1.8, 2.6), rand(0, Math.PI), 0, Math.PI * 2);
      crackCtx.fill();
    }

    const arms = isMicro ? Math.floor(rand(2, 4)) : Math.floor(rand(4, 7) + combo * 1.5);
    const baseAngle = rand(0, Math.PI * 2);
    for (let i = 0; i < arms; i++) {
      const a = baseAngle + (i / arms) * Math.PI * 2 + rand(-0.42, 0.42);
      const len = isMicro ? rand(18, 34) : rand(32, 64) + localFrac * 18 + combo * 10;
      const width = isMicro ? rand(1.1, 1.7) : rand(1.75, 2.65) + localFrac * 0.35;
      strokeHairlineBranch(crackCtx, tapX, tapY, a, len, width, isMicro ? 0 : 1);
    }
    crackCtx.restore();

    state.crackStamps += 1;
    invalidate(crackTex, crackCanvas, tapX, tapY, isMicro ? 112 : 210);
    return true;
  }

  function resetGame(playSound = false) {
    clearTimeout(state.verdictTimer);
    audio.updateDragVoice(false);
    setPhase('idle');
    state.tapCount = 0;
    state.targetTaps = rollTargetTaps();
    state.sameSpotCap = Math.min(MAX_TAPS_FALLBACK, state.targetTaps + Math.floor(rand(2, 6)));
    state.squash = 0;
    state.squashTarget = 0;
    state.squashVel = 0;
    state.squashBounce = 0;
    state.facePrevStage = 0;
    state.faceCurrStage = 0;
    state.faceMix = 1;
    state.collapse = 0;
    state.collapseActive = false;
    state.firstTapTime = 0;
    state.lastTapTime = 0;
    state.combo = 0;
    state.verdictUnlockedAt = 0;
    state.shakeTime = 0;
    state.shakeAmp = 0;
    state.pulse?.cancel();
    clearDents();
    clearDamage();
    clearCracks();
    clearTrail();

    updateMood(0, false);
    els.stageTitle.classList.remove('is-dimmed');
    els.idleHint.hidden = false;
    els.progressPill.hidden = true;
    els.tapCount.textContent = '0';
    els.verdictOverlay.hidden = true;
    els.verdictRecord.hidden = true;

    if (playSound) audio.playReset();
    ensureLoop();
  }

  /** 即时第 0 帧凹陷响应（告别 0.22 迟缓起步）：按下瞬间肉眼可见压下去！ */
  function spawnDent(u, v, { localDmg, isFinal, isPostSquish, held, zone, silent = false }) {
    for (let n = 0; n < MAX_DENTS && dents[nextDentIdx].held; n++) {
      nextDentIdx = (nextDentIdx + 1) % MAX_DENTS;
    }
    const d = dents[nextDentIdx];
    nextDentIdx = (nextDentIdx + 1) % MAX_DENTS;
    const now = performance.now();
    const clampedU = clamp(u, (POUCH.x1 + 56) / W, (POUCH.x2 - 56) / W);
    const clampedV = clamp(v, (POUCH.y1 + 90) / H, (POUCH.y2 - 48) / H);
    const isSoftZone = isPostSquish || localDmg >= 0.72;
    const baseDelay = zone ? zone.snapDelay : 0.014;

    d.x = clampedU;
    d.y = clampedV;
    d.vx = 0;
    d.vy = 0;
    d.silent = silent;
    d.isSoftZone = isSoftZone;
    d.softnessAtBirth = isPostSquish ? 1.0 : clamp(localDmg, 0, 1);
    d.radius = isFinal ? 0.24 : isSoftZone ? rand(0.18, 0.215) : 0.152 + localDmg * 0.055;
    d.peakDepth = isFinal ? 1.04 : silent ? 0.42 : isSoftZone ? 0.96 : 0.86 + localDmg * 0.18;

    if (!silent && !isSoftZone && !isFinal && !reducedMotion) {
      d.depth = 0.60 + localDmg * 0.14;
      d.targetDepth = held ? 1.02 : 0.56 + localDmg * 0.20;
      d.snapDelay = baseDelay * (1 - localDmg * 0.55);
      d.snapped = false;
      d.vel = 3.2;
    } else {
      d.depth = silent ? 0.30 : (isPostSquish ? 0.66 : d.peakDepth);
      d.targetDepth = held ? (silent ? 0.44 : (isSoftZone ? 1.08 : 0.98)) : (isFinal ? 0.54 : (silent ? 0.12 : 0.64));
      d.snapDelay = 0;
      d.snapped = true;
      d.vel = silent ? 1.2 : 3.8;
    }

    d.contact = silent ? 0.25 : (held ? 0.96 : 0.76);
    d.residual = silent ? 0.0 : (isSoftZone ? 0.64 : 0.36 + localDmg * 0.22);
    d.outside = false;
    d.held = held;
    d.birth = now;
    d.snapFlash = silent ? 0.0 : (isSoftZone ? 0.22 : 1.0);
    d.lastMoveAt = now;
    d.lastDragCrackAt = now;
    d.lastDragStampAt = now;
    d.lastHoldPulseAt = now + 180;
    d.lastDragU = clampedU;
    d.lastDragV = clampedV;
    d.lastTrailU = clampedU;
    d.lastTrailV = clampedV;
    d.speedNorm = 0;
    return d;
  }

  function triggerDirectionalShake(u, v, amp, dur) {
    if (reducedMotion || !audio.hapticEnabled || amp <= 0) {
      state.shakeTime = 0;
      state.shakeAmp = 0;
      return;
    }
    const dx = 0.5 - u;
    const dy = 0.54 - v;
    const len = Math.hypot(dx, dy) || 1;
    state.shakeDirX = (dx / len) * 0.55 + rand(-0.4, 0.4);
    state.shakeDirY = (dy / len) * 0.55 + 0.65;
    if (audio.isIOS && els.canvas.animate) {
      const p = Math.min(4.6, amp * 1.02);
      state.pulse?.cancel();
      state.pulse = els.canvas.animate([0, 1, -0.58, 0.24, 0].map((k, i) => ({
        transform: 'translate3d(' + (-k * p * (u - 0.5) * 2) + 'px,' + (k * p) + 'px,0)',
        offset: [0, 0.10, 0.34, 0.62, 1][i],
      })), { duration: dur > 0.2 ? 158 : 102, easing: 'linear' });
      amp *= 0.35;
    }
    state.shakeTime = dur;
    state.shakeDur = Math.max(0.05, dur);
    state.shakeAmp = amp;
  }

  function triggerGrandCollapse(u, v) {
    state.collapseActive = true;
    state.collapse = 0.005;
    state.collapseStart = performance.now();
    state.collapseOriginX = u;
    state.collapseOriginY = v;
    setPhase('settling');
    updateMood(STAGES.length - 1, true);
    flashMoodCrack();
    clearTimeout(state.verdictTimer);
    state.verdictTimer = setTimeout(() => {
      showVerdict();
    }, 640);
  }

  function flushImmediate() {
    if (!state.ready || document.hidden) return;
    const now = performance.now();
    update(0.014, now);
    render(now);
    ensureLoop();
  }

  function pressAt(u, v, pointerId = null, pointerType = 'mouse', isTrusted = false) {
    if (!state.ready) return;
    if (!isInsidePouchUv(u, v)) return;

    const px = u * W;
    const py = v * H;
    const isPost = state.phase === 'done' || state.phase === 'settling';

    // 空袋与保护区：严格不计数、不破壳、不创建音频上下文/不震动/不响脆音；
    // 保护区仅提供极柔和静音形变避免“点上去像死屏”
    if (!isPost && !isNearBody(px, py)) {
      if (isInsideSafeZone(px, py)) {
        const dent = spawnDent(u, v, { localDmg: 1, isFinal: false, isPostSquish: false, held: pointerId !== null, zone: null, silent: true });
        if (pointerId !== null) activeDents.set(pointerId, dent);
        flushImmediate();
      }
      return;
    }

    if (audio.enabled) audio.unlock();
    if (isTrusted && pointerType === 'touch') audio.touchFeedback();

    const pan = clamp((u - 0.5) * 1.15, -0.65, 0.65);
    const isPinch = pointerId !== null && activeDents.size >= 1;

    if (isPost) {
      const dent = spawnDent(u, v, { localDmg: 1, isFinal: false, isPostSquish: true, held: pointerId !== null, zone: null });
      if (pointerId !== null) activeDents.set(pointerId, dent);
      if (state.collapse >= 0.999) stampTrailSegment(dent.x, dent.y, dent.x, dent.y, 0.62);
      const haptic = audio.triggerHaptic(1, true, { localDamage: 1, isPinch });
      audio.playStageTap(1, true, { pan, localDamage: 1, isPinch });
      triggerDirectionalShake(u, v, haptic.shakeAmp * 0.52, 0.09);
      flushImmediate();
      return;
    }

    const now = performance.now();
    if (state.phase === 'idle') {
      setPhase('playing');
      state.firstTapTime = now;
      els.stageTitle.classList.add('is-dimmed');
      els.idleHint.hidden = true;
      els.progressPill.hidden = false;
    }

    const dtTap = state.lastTapTime > 0 ? (now - state.lastTapTime) : 9999;
    state.combo = dtTap < 380 ? clamp(state.combo + 0.25, 0, 1) : Math.max(0, state.combo - 0.35);
    state.lastTapTime = now;
    state.tapCount += 1;

    const beforeDmg = sampleLocalDamageAt(px, py);
    const localBefore = beforeDmg.frac;
    const zone = getZoneProfile(px, py);
    const pinchBoost = isPinch ? 1.22 : 1.0;

    const crushRadius = (88 + zone.radiusBoost + state.combo * 14 + (localBefore < 0.3 ? 6 : 20)) * (isPinch ? 1.14 : 1.0);
    const addFrac = (localBefore < 0.30 ? 0.34 : (localBefore < 0.64 ? 0.32 + state.combo * 0.035 : 0.26)) * zone.fracMult * pinchBoost;
    const addCrush = (localBefore < 0.5 ? 0.54 : 0.38) * zone.crushMult * pinchBoost;
    const addKnead = localBefore >= 0.62 ? 0.36 : 0.08;
    const crossedMud = localBefore < 0.66 && (localBefore + addFrac) >= 0.66;

    if (isNearBody(px, py) && (localBefore < 0.995 || beforeDmg.knead < 0.99)) {
      applyLocalCrush(px, py, crushRadius, addFrac, addCrush, addKnead, false);
    }

    if (localBefore < 0.72) {
      stampHairlineCrack(px, py, localBefore, state.combo, false);
    }

    const nextExpr = getExprStageForProgress(state.coverage, state.tapCount);
    if (nextExpr !== state.faceCurrStage) {
      state.facePrevStage = state.faceCurrStage;
      state.faceCurrStage = nextExpr;
      state.faceMix = 0;
      updateMood(nextExpr, true);
    }

    refreshSquashTarget();
    const isFinal = shouldCollapse();

    els.tapCount.textContent = String(state.tapCount);
    bumpProgressPill();
    if (localBefore < 0.72 || isFinal) flashMoodCrack();

    const dent = spawnDent(u, v, {
      localDmg: localBefore,
      isFinal,
      isPostSquish: false,
      held: pointerId !== null,
      zone,
    });
    if (pointerId !== null) activeDents.set(pointerId, dent);

    const opts = {
      isFinal,
      isOozeBeat: crossedMud,
      pan,
      localDamage: localBefore,
      combo: state.combo,
      zonePitch: zone.pitch,
      isPinch,
    };
    const haptic = audio.triggerHaptic(state.coverage, false, opts);
    audio.playStageTap(state.coverage, false, opts);
    triggerDirectionalShake(u, v, haptic.shakeAmp * 0.56, isFinal ? 0.28 : 0.11);

    if (isFinal) {
      triggerGrandCollapse(u, v);
    }
    flushImmediate();
  }

  function releasePointer(pointerId, silent = false) {
    const isPost = state.phase === 'done' || state.phase === 'settling';

    const finishOne = (d) => {
      const holdSec = Math.max(0, (performance.now() - d.birth) / 1000);
      if (!silent && !d.silent && d.held && holdSec > 0.05) {
        const pan = clamp((d.x - 0.5) * 1.15, -0.65, 0.65);
        const dmg = isPost ? 1 : sampleLocalDamageAt(d.x * W, d.y * H).frac;
        audio.playRelease(dmg, isPost, pan, holdSec);
        if (!isPost && dmg > 0.08 && dmg < 0.72) {
          audio.triggerMicroHaptic('release');
        }
      }
      d.held = false;
      d.vx = 0;
      d.vy = 0;
      d.speedNorm = 0;
      d.birth = performance.now();
      d.targetDepth = d.residual;
    };

    if (pointerId === null) {
      for (const d of activeDents.values()) finishOne(d);
      activeDents.clear();
    } else {
      const d = activeDents.get(pointerId);
      if (d) {
        finishOne(d);
        activeDents.delete(pointerId);
      }
    }

    if (activeDents.size === 0) {
      audio.updateDragVoice(false);
      els.canvas.classList.remove('is-pressing');
    }
  }

  function showVerdict() {
    const elapsedSec = (state.lastTapTime - state.firstTapTime) / 1000;
    const speed = state.tapCount / Math.max(0.8, elapsedSec);
    let tier = 'normal';
    if (speed > 3.2) tier = 'fast';
    else if (speed < 1.35) tier = 'slow';

    const pool = VERDICT_COMMENTS[tier];
    const stats = recordRound(state.tapCount);
    if (els.verdictBadge) els.verdictBadge.textContent = VERDICT_BADGES[tier];
    els.verdictCount.textContent = String(state.tapCount);
    els.verdictComment.textContent = pool[Math.floor(Math.random() * pool.length)];
    els.verdictRecord.textContent = '已捏完 ' + stats.rounds + ' 只草本仔';
    els.verdictRecord.hidden = false;
    els.progressPill.hidden = true;
    els.verdictOverlay.hidden = false;
    setPhase('done');
    state.verdictUnlockedAt = performance.now() + 340;
  }

  let lastTime = performance.now();
  function tick(now) {
    rafId = null;
    if (document.hidden) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;
    if (state.ready) {
      update(dt, now);
      render(now);
    }
    const alive =
      state.faceMix < 1 ||
      state.shakeTime > 0 ||
      trailEnergy > 0.004 ||
      Math.abs(state.squashTarget - state.squash) > 0.002 ||
      Math.abs(state.squashVel) > 0.002 ||
      Math.abs(state.squashBounce) > 0.002 ||
      (state.collapseActive && state.collapse < 1) ||
      dents.some((d) => d.held || d.depth > 0.0005 || d.targetDepth > 0.0005 || d.contact > 0.001 || d.snapFlash > 0.002);
    if (alive) {
      rafId = requestAnimationFrame(tick);
    } else {
      audio.updateDragVoice(false);
    }
  }

  function ensureLoop() {
    if (!document.hidden && state.ready && rafId === null) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  function update(dt, now) {
    if (state.faceMix < 1) {
      state.faceMix = Math.min(1, state.faceMix + dt / 0.085);
    }
    if (state.collapseActive && state.collapse < 1) {
      state.collapse = reducedMotion ? 1 : clamp((now - state.collapseStart) / 520, 0.005, 1);
    }
    if (state.collapseActive && !reducedMotion) {
      const ce = (now - state.collapseStart) / 1000;
      state.squashBounce = ce < 0.72 ? Math.sin(ce * 16.5) * Math.exp(-ce * 5.8) : 0;
    } else {
      state.squashBounce = 0;
    }
    if (!reducedMotion && (Math.abs(state.squashTarget - state.squash) > 0.0005 || Math.abs(state.squashVel) > 0.0005)) {
      const sAcc = 92 * (state.squashTarget - state.squash) - 15 * state.squashVel;
      state.squashVel += sAcc * dt;
      state.squash = clamp(state.squash + state.squashVel * dt, 0, 1.08);
    }
    if (state.shakeTime > 0) {
      state.shakeTime = Math.max(0, state.shakeTime - dt);
    }

    if (trailEnergy > 0.004) {
      decayTrail(dt);
    }

    let anyMoving = false;
    for (const d of dents) {
      if (d.depth <= 0.0005 && d.targetDepth <= 0.0005 && d.contact <= 0.001 && d.snapFlash <= 0.002) {
        d.depth = 0;
        d.contact = 0;
        d.snapFlash = 0;
        d.vx = 0;
        d.vy = 0;
        continue;
      }

      if (!d.snapped) {
        d.snapDelay -= dt;
        if (d.snapDelay <= 0) {
          d.snapped = true;
          d.depth = Math.max(d.depth, d.peakDepth * 0.94);
          d.vel = 4.2;
          d.snapFlash = 1.0;
        }
      }

      if (d.snapFlash > 0) {
        d.snapFlash = Math.max(0, d.snapFlash - dt * 7.0);
      }

      // 拖动停顿后自动将推动方向与连续揉声柔和归零（静止绝对不出声！）
      const idleMs = now - d.lastMoveAt;
      if (idleMs > 65) {
        d.vx *= Math.exp(-dt * 14);
        d.vy *= Math.exp(-dt * 14);
        d.speedNorm *= Math.exp(-dt * 16);
      } else if (d.held && !d.outside && !d.silent && d.speedNorm > 0.04) {
        anyMoving = true;
      }

      const age = (now - d.birth) / 1000;
      if (!d.held) {
        const linger = d.silent ? 0.34 : (d.isSoftZone ? 1.38 : 0.88);
        const f = clamp((age - 0.14) / (linger - 0.14), 0, 1);
        d.targetDepth = d.residual * (1 - f * f * (3 - 2 * f));
        d.contact = Math.max(0, d.contact - dt * (age > 0.16 ? 3.2 : 0.6));
      } else {
        d.contact = Math.min(0.96, d.contact + dt * 4.5);
        const isPost = state.phase === 'done' || state.phase === 'settling';
        if (!d.outside && !d.silent && state.phase === 'playing' && now >= d.lastHoldPulseAt) {
          const px = d.x * W;
          const py = d.y * H;
          d.lastHoldPulseAt = now + 115;
          if (isNearBody(px, py)) {
            const local = sampleLocalDamageAt(px, py);
            const pan = clamp((d.x - 0.5) * 1.15, -0.65, 0.65);
            if (local.knead < 0.985) applyLocalCrush(px, py, 80, 0.12, 0.22, 0.08, true);
            d.isSoftZone = local.frac >= 0.70;
            d.snapFlash = Math.max(d.snapFlash, d.isSoftZone ? 0.14 : 0.44);
            d.targetDepth = Math.min(1.08, d.targetDepth + 0.02);
            if (d.speedNorm < 0.12) audio.playHoldCreep(local.frac, false, pan);
            audio.triggerMicroHaptic('drag');

            const nextExpr = getExprStageForProgress(state.coverage, state.tapCount);
            if (nextExpr !== state.faceCurrStage) {
              state.facePrevStage = state.faceCurrStage;
              state.faceCurrStage = nextExpr;
              state.faceMix = 0;
              updateMood(nextExpr, true);
            }
            refreshSquashTarget();
            if (shouldCollapse()) {
              triggerGrandCollapse(d.x, d.y);
              audio.playStageTap(1, false, { isFinal: true, pan, localDamage: local.frac });
              audio.triggerHaptic(1, false, { isFinal: true });
            }
          }
        } else if (!d.outside && !d.silent && isPost && now >= d.lastHoldPulseAt + 140) {
          d.lastHoldPulseAt = now + 260;
          d.targetDepth = Math.min(1.12, d.targetDepth + 0.015);
          if (d.speedNorm < 0.12) {
            const pan = clamp((d.x - 0.5) * 1.15, -0.65, 0.65);
            audio.playHoldCreep(1, true, pan);
          }
        }
      }

      const stiffness = d.held ? (d.isSoftZone ? 260 : 310) : (d.isSoftZone ? 62 : 165);
      const damping = d.held ? (d.isSoftZone ? 24 : 25) : (d.isSoftZone ? 14 : 16);
      const acc = stiffness * (d.targetDepth - d.depth) - damping * d.vel;
      d.vel += acc * dt;
      d.depth = clamp(d.depth + d.vel * dt, 0, 1.15);
    }

    if (!anyMoving && audio.dragActive) {
      audio.updateDragVoice(false);
    }
  }

  function render(now) {
    const shakeElapsed = Math.max(0, state.shakeDur - state.shakeTime);
    const shakeF = state.shakeTime > 0 ? Math.exp(-shakeElapsed * 24) * clamp(state.shakeTime / 0.05, 0, 1) : 0;
    const osc = Math.cos(now * 0.13);
    const shX = (state.shakeDirX + osc * 0.35) * state.shakeAmp * shakeF;
    const shY = (state.shakeDirY + osc * 0.25) * state.shakeAmp * shakeF;

    if (webgl) {
      const { gl, uniforms } = webgl;
      const quality = Math.min(2, Math.max(1.55, window.devicePixelRatio || 1));
      const w = Math.min(W, Math.max(320, Math.round(els.canvas.clientWidth * quality / 3) * 3));
      if (els.canvas.width !== w) {
        els.canvas.width = w;
        els.canvas.height = w * 4 / 3;
      }
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      flushTextures();

      const useTrail = state.collapse >= 0.999 ? 1.0 : 0.0;
      if (useTrail > 0.5 && trailDirty) {
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, trailTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, trailCanvas);
        trailDirty = false;
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, textures[0]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, textures[5]);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, textures[8]);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, textures[state.facePrevStage]);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, textures[state.faceCurrStage]);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, useTrail > 0.5 ? trailTex : damageTex);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, crackTex);
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, textures[7]);

      gl.uniform1f(uniforms.faceMix, state.faceMix);
      gl.uniform1f(uniforms.collapse, state.collapse);
      gl.uniform2f(uniforms.collapseOrigin, state.collapseOriginX, state.collapseOriginY);
      gl.uniform1f(uniforms.coverage, state.coverage);
      gl.uniform1f(uniforms.squash, state.squash);
      gl.uniform1f(uniforms.squashBounce, state.squashBounce);
      gl.uniform1f(uniforms.postMode, (state.phase === 'done' || state.phase === 'settling') ? 1.0 : 0.0);
      gl.uniform1f(uniforms.useTrail, useTrail);
      gl.uniform1f(uniforms.breath, (!reducedMotion && state.phase === 'idle') ? Math.sin(now * 0.0022) * 0.004 : 0);

      let sheenPos = -2.0;
      if (!reducedMotion && state.phase === 'idle') {
        const cyc = (now % 5500) / 5500;
        if (cyc < 0.24) sheenPos = -0.3 + (cyc / 0.24) * 2.0;
      }
      gl.uniform1f(uniforms.sheenPos, sheenPos);
      gl.uniform2f(uniforms.shake, shX / W, shY / H);

      for (let i = 0; i < MAX_DENTS; i++) {
        const d = dents[i];
        const o = i * 4;
        const o2 = i * 2;
        dentPosArr[o] = d.x;
        dentPosArr[o + 1] = d.y;
        dentPosArr[o + 2] = d.snapFlash;
        dentPosArr[o + 3] = d.softnessAtBirth;
        dentDataArr[o] = d.radius;
        dentDataArr[o + 1] = d.depth;
        dentDataArr[o + 2] = d.contact;
        dentDataArr[o + 3] = d.held ? 1 : 0;
        dentDirArr[o2] = d.vx;
        dentDirArr[o2 + 1] = d.vy;
      }
      gl.uniform4fv(uniforms.dentPos, dentPosArr);
      gl.uniform4fv(uniforms.dentData, dentDataArr);
      gl.uniform2fv(uniforms.dentDir, dentDirArr);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (ctx2d) {
      renderFlat(shX, shY);
    }
  }

  function getUvFromEvent(ev) {
    const rect = els.canvas.parentElement.getBoundingClientRect();
    return {
      u: clamp((ev.clientX - rect.left) / rect.width, 0, 1),
      v: clamp((ev.clientY - rect.top) / rect.height, 0, 1),
    };
  }

  function bindEvents() {
    els.canvas.addEventListener('pointerdown', (ev) => {
      if ((ev.button !== undefined && ev.button !== 0) || activeDents.size >= MAX_DENTS) return;
      ev.preventDefault();
      try { els.canvas.setPointerCapture(ev.pointerId); } catch {}
      const { u, v } = getUvFromEvent(ev);
      if (isInsidePouchUv(u, v)) {
        els.canvas.classList.add('is-pressing');
      }
      pressAt(u, v, ev.pointerId, ev.pointerType, ev.isTrusted);
    });

    els.canvas.addEventListener('pointermove', (ev) => {
      const dent = activeDents.get(ev.pointerId);
      if (!dent) return;
      const { u, v } = getUvFromEvent(ev);
      if (!isInsidePouchUv(u, v)) {
        dent.outside = true;
        dent.speedNorm = 0;
        audio.updateDragVoice(false);
        return;
      }
      dent.outside = false;

      const prevX = dent.x;
      const prevY = dent.y;
      dent.x = clamp(u, (POUCH.x1 + 56) / W, (POUCH.x2 - 56) / W);
      dent.y = clamp(v, (POUCH.y1 + 90) / H, (POUCH.y2 - 48) / H);

      if (dent.silent) {
        ensureLoop();
        return;
      }

      const now = performance.now();
      const dtMove = Math.max(0.008, (now - dent.lastMoveAt) / 1000);
      const dx = dent.x - prevX;
      const dy = dent.y - prevY;
      const stepDist = Math.hypot(dx, dy);
      if (stepDist > 0.001) {
        // 平滑记录实时推动方向与归一化速度（驱动前方挤起泥脊与连续麻薯揉声）
        const instVx = (dx / dtMove) * 0.55;
        const instVy = (dy / dtMove) * 0.55;
        dent.vx = clamp(dent.vx * 0.45 + instVx * 0.55, -1.2, 1.2);
        dent.vy = clamp(dent.vy * 0.45 + instVy * 0.55, -1.2, 1.2);
        dent.speedNorm = clamp(Math.hypot(dx, dy) / dtMove / 1.45, 0, 1);
        dent.lastMoveAt = now;
      }

      const isPost = state.phase === 'done' || state.phase === 'settling';
      const px = dent.x * W;
      const py = dent.y * H;

      if (isPost && state.collapse >= 0.999) {
        const seg = Math.hypot(dent.x - dent.lastTrailU, dent.y - dent.lastTrailV);
        if (seg >= 0.006) {
          stampTrailSegment(dent.lastTrailU, dent.lastTrailV, dent.x, dent.y, clamp(0.45 + dent.speedNorm * 0.5, 0.45, 0.95));
          dent.lastTrailU = dent.x;
          dent.lastTrailV = dent.y;
        }
      }

      if (!isPost && !isNearBody(px, py)) {
        audio.updateDragVoice(false);
        return;
      }

      const local = isPost ? { frac: 1 } : sampleLocalDamageAt(px, py);
      const pan = clamp((dent.x - 0.5) * 1.15, -0.65, 0.65);
      dent.isSoftZone = isPost || local.frac >= 0.72;
      audio.updateDragVoice(true, dent.speedNorm, local.frac, isPost, pan);
      ensureLoop();

      const moved = Math.hypot(dent.x - dent.lastDragU, dent.y - dent.lastDragV);
      if (moved >= 0.020) {
        audio.triggerMicroHaptic('drag');
        dent.lastDragU = dent.x;
        dent.lastDragV = dent.y;
        dent.snapFlash = Math.max(dent.snapFlash, dent.isSoftZone ? 0.14 : 0.52);

        if (!isPost && isNearBody(px, py) && now - dent.lastDragStampAt >= 86) {
          applyLocalCrush(px, py, 66, 0.20, 0.24, 0.20, true);
          const nextExpr = getExprStageForProgress(state.coverage, state.tapCount);
          if (nextExpr !== state.faceCurrStage) {
            state.facePrevStage = state.faceCurrStage;
            state.faceCurrStage = nextExpr;
            state.faceMix = 0;
            updateMood(nextExpr, true);
          }
          dent.lastDragStampAt = now;

          if (local.frac < 0.75 && now - dent.lastDragCrackAt >= 125) {
            stampHairlineCrack(px, py, local.frac, state.combo, true);
            dent.lastDragCrackAt = now;
          }

          refreshSquashTarget();
          if (shouldCollapse()) {
            triggerGrandCollapse(dent.x, dent.y);
            audio.playStageTap(1, false, { isFinal: true, pan, localDamage: local.frac });
            audio.triggerHaptic(1, false, { isFinal: true });
          }
        }
      }
    });

    els.canvas.addEventListener('pointerup', (ev) => {
      const dent = activeDents.get(ev.pointerId);
      if (ev.isTrusted && dent && !dent.silent) {
        if (audio.enabled && audio.ctx?.state !== 'running') audio.unlock();
      }
      releasePointer(ev.pointerId, false);
    });
    els.canvas.addEventListener('pointercancel', (ev) => releasePointer(ev.pointerId, true));
    els.canvas.addEventListener('lostpointercapture', (ev) => releasePointer(ev.pointerId, true));
    window.addEventListener('blur', () => releasePointer(null, true));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        releasePointer(null, true);
        audio.updateDragVoice(false);
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = null;
      } else {
        ensureLoop();
      }
    });

    window.addEventListener('keydown', (ev) => {
      if (ev.code === 'Space' || ev.code === 'Enter') {
        if (ev.repeat) return;
        if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
        ev.preventDefault();
        if (state.phase === 'done' && performance.now() >= state.verdictUnlockedAt) {
          resetGame(true);
        } else {
          const uncrushed = COVERAGE_CELLS.filter((c) => c.frac < 0.72);
          const pick = uncrushed.length
            ? uncrushed[Math.floor(Math.random() * uncrushed.length)]
            : COVERAGE_CELLS[0];
          if (!pick) return;
          pressAt(pick.x / W, pick.y / H, null, 'keyboard', ev.isTrusted);
        }
      }
    });

    els.btnSound.addEventListener('click', () => {
      audio.enabled = !audio.enabled;
      els.btnSound.setAttribute('aria-pressed', String(audio.enabled));
      if (audio.enabled) {
        audio.unlock();
        audio.playReset();
      } else {
        showToast('已关闭音效', 1300);
      }
    });

    els.btnHaptic.addEventListener('click', () => {
      audio.hapticEnabled = !audio.hapticEnabled;
      if (!audio.hapticEnabled) {
        state.shakeTime = 0;
        state.pulse?.cancel();
        if (audio.canVibrate) try { navigator.vibrate(0); } catch {}
      }
      els.btnHaptic.setAttribute('aria-pressed', String(audio.hapticEnabled));
      if (audio.hapticEnabled) {
        if (audio.canVibrate) {
          try { navigator.vibrate([12, 18, 10]); } catch {}
          showToast('已开启震动反馈', 1300);
        } else {
          audio.touchFeedback();
          showToast(
            audio.canSwitch ? '已尝试系统轻触反馈，强度由系统决定' : reducedMotion ? '浏览器没有震动接口，已减少动态效果' : '当前浏览器使用轻微屏震',
            2200
          );
        }
      } else {
        showToast('已关闭震动反馈', 1300);
      }
    });

    els.btnReset.addEventListener('click', () => {
      audio.unlock();
      resetGame(true);
    });

    els.btnNext.addEventListener('click', () => {
      if (performance.now() < state.verdictUnlockedAt) return;
      audio.unlock();
      resetGame(true);
    });
  }

  async function init() {
    bindEvents();
    window.addEventListener('resize', ensureLoop);
    resetGame(false);
    try {
      const stageImgs = await Promise.all(STAGES.map((s) => loadImage(s.src)));
      stageImgs.forEach((img, i) => {
        images[i] = img;
        if (webgl && i !== 2 && i !== 4) textures[i] = createTexture(webgl.gl, img);
      });
      buildHitMap(images[0]);
      state.ready = true;
      els.loadingMask.classList.add('is-hidden');
      setTimeout(() => { els.loadingMask.hidden = true; }, 280);
      ensureLoop();
    } catch (err) {
      console.error(err);
      els.loadingMask.innerHTML = '<p>素材加载失败，请稍后重试。</p><button type="button" class="retry-btn" id="btn-retry">重新加载</button>';
      const retry = document.getElementById('btn-retry');
      if (retry) retry.addEventListener('click', () => window.location.reload());
    }
  }

  init();
})();
