/**
 * 脆皮草本仔 · 真·逐点压扁裂开 + 表情解耦 + 酥脆总崩解 + 软糯“手作袋”引擎
 * 核心架构：
 * 1. 本体外壳全程由 stage-00 起步，彻底告别“点左裂右 / 随机跳点出泥”：
 *    - uDamageTex（480×640 三通道空间损伤场）：
 *      R = 不可逆塑性压扁高度（按压后永久塌扁、向外摊宽，不再像硅胶弹回）
 *      G = 局部碎裂阶段（0 完好绿壳 → 0.25 细裂纹 → 0.55 stage-06 大片薄壳 → 0.85+ 真实 stage-10 抹茶泥）
 *      B = 碎壳揉碎混合度（反复揉压同处，尖锐绿片柔化融合为均匀绵密泥）
 *    - uCrackTex（960×1280 极细蛋壳级程序脆纹网络，绿色外壳色度门控 + 保护区双层擦除）
 * 2. 可爱表情彻底解耦：仅在 FACE_EXPR 柔边椭圆内随总压扁度独立切换 stage-00/01/03/06/08 表情！
 * 3. 高潮总崩解：身体真实压扁覆盖率达到 66% 且至少 17 下（或有效点击达到 35 下）时，
 *    从最后点击处发起约 0.52s 的有机波浪崩解，全壳融进 stage-10 微笑与碎散 Herb！
 * 4. 终局“手作袋”模式：深沉缓慢陷入 + 指印柔和滞留 0.9–1.5s，拖动连续抹泥。
 */
(function () {
  'use strict';

  const W = 960;
  const H = 1280;
  const DW = 480;
  const DH = 640;
  const MAX_DENTS = 8;

  // 触发总崩解的真实压扁覆盖率阈值与安全兜底点击数（保留 17~35 惊喜节奏）
  const COLLAPSE_COVERAGE = 0.66;
  const MIN_TAPS_TO_COLLAPSE = 17;
  const MAX_TAPS_FALLBACK = 35;

  // 透明 PVC/EVA 自封袋内部点击热区（960x1280 坐标系）
  const POUCH = { x1: 100, y1: 184, x2: 858, y2: 1102 };

  // 五官 & 白字保护区（保证表情和 Herb 早期清晰可爱，绝不糊脸/重字）
  const FACE_SAFE = { cx: 480, cy: 650, rx: 135, ry: 102 };
  const TEXT_SAFE = { cx: 466, cy: 809, rx: 92, ry: 39 };
  // 表情独立置换椭圆（实测覆盖眉毛 y=554 至张嘴下沿 y=726，完整切换惊讶 O / 撇嘴 / > < / 晕眼）
  const FACE_EXPR = { cx: 480, cy: 642, rx: 128, ry: 108 };

  // Use the actual green silhouette, including the leaf tip, fingers and both feet.
  // A ten-pixel hit tolerance only applies to a thin edge, never to the empty pouch.
  const shell = new Uint8Array(W * H);
  const COVERAGE_CELLS = [];
  function buildHitMap(source) {
    const c = document.createElement('canvas');
    c.width=W; c.height=H;
    const g=c.getContext('2d');
    g.drawImage(source,0,0);
    const data=g.getImageData(0,0,W,H).data;
    for (let y=309;y<1035;y++) for(let x=246;x<708;x++){
      const n=y*W+x, i=n*4;
      if(data[i+1]-data[i]>9 && data[i+1]-data[i+2]>24 && !isInsideSafeZone(x,y)){
        shell[n]=1;
        if(x%16===8 && y%16===8) COVERAGE_CELLS.push({x,y,frac:0,crush:0,knead:0});
      }
    }
    if(webgl){
      // Precompute a continuous 26 px eight-neighbour falloff, replacing the eight isolated samples.
      // Pack it in the unused base alpha. RGB is unchanged, even at zero alpha.
      const dist=new Uint8Array(W*H);
      for(let i=0;i<dist.length;i++)dist[i]=shell[i]?0:78;
      for(let y=300;y<1060;y++)for(let x=200;x<760;x++){
        const i=y*W+x;
        dist[i]=Math.min(dist[i],3+dist[i-1],3+dist[i-W],4+dist[i-W-1],4+dist[i-W+1]);
      }
      for(let y=1059;y>=300;y--)for(let x=759;x>=200;x--){
        const i=y*W+x;
        dist[i]=Math.min(dist[i],3+dist[i+1],3+dist[i+W],4+dist[i+W-1],4+dist[i+W+1]);
      }
      for(let i=0;i<dist.length;i++)data[i*4+3]=255*clamp(1-dist[i]/78,0,1);
      const gl=webgl.gl;
      gl.bindTexture(gl.TEXTURE_2D,textures[0]);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(data.buffer));
    }
    c.width=c.height=1;
  }
  const STORAGE_KEY = 'crispy-herb-stats-v1';

  // 9 张像素对齐主帧（保留全部原图，按职能分工）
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

  // 表情随总覆盖度独立演戏（绝不带动身体未捏部位提前裂开）
  const EXPR_SEQUENCE = [
    { stageIdx: 0, at: 0.00 },
    { stageIdx: 1, at: 0.01 },
    { stageIdx: 3, at: 0.24 },
    { stageIdx: 5, at: 0.46 },
    { stageIdx: 6, at: 0.65 },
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

  // ---------------- WebGL 局部真实压扁裂壳 + 表情解耦 + 崩解波 + 手作袋着色器 ----------------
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
    uniform sampler2D uDamageTex;     // 5: 局部三通道损伤场 (R=压扁, G=碎裂, B=揉匀)
    uniform sampler2D uCrackTex;      // 6: 极细蛋壳级程序脆纹
    uniform sampler2D uCollapseTex;   // 7: stage-09 崩解过渡帧

    uniform float uFaceMix;
    uniform float uCollapse;          // 0..1 酥脆总崩解波进度
    uniform vec2 uCollapseOrigin;     // 最后一击原点，波浪从手指处向外炸开
    uniform float uCoverage;          // 0..1 整体压扁度
    uniform vec2 uRes;
    uniform vec4 uPouch;
    uniform vec4 uFaceExpr;           // cx, cy, rx, ry (UV 空间)
    uniform float uBreath;
    uniform float uSheenPos;
    uniform vec2 uShake;
    uniform float uPostMode;          // 0..1 进入终局“手作袋”模式

    uniform vec4 uDentPos[${MAX_DENTS}];
    uniform vec4 uDentData[${MAX_DENTS}];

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
      vec2 baseUv = vUv + uShake * pouchMask(vUv);
      float inside = pouchMask(vUv);

      vec2 center = vec2(0.5, 0.54);
      vec2 uv = baseUv - (baseUv - center) * (uBreath * inside);

      // 1. 温和无折叠的塑性微压扁外推（避免撕裂成空心条带或悬浮碎屑！）
      vec2 dStep = vec2(18.0 / uRes.x, 18.0 / uRes.y);
      float rL = texture2D(uDamageTex, uv - vec2(dStep.x, 0.0)).r;
      float rR = texture2D(uDamageTex, uv + vec2(dStep.x, 0.0)).r;
      float rU = texture2D(uDamageTex, uv - vec2(0.0, dStep.y)).r;
      float rD = texture2D(uDamageTex, uv + vec2(0.0, dStep.y)).r;
      vec2 plasticGrad = vec2(rR - rL, rD - rU);
      // 保护脸部与 Herb 白字不被外扩位移拉扯变形
      float fProtect = 1.0 - smoothstep(0.87, 1.11, length((uv*uRes-vec2(480.,650.))/vec2(135.,102.)));
      vec2 herbNorm = (uv - vec2(466.,809.) / uRes) / (vec2(98.,45.) / uRes);
      float hProtect = 1.0 - smoothstep(0.85, 1.20, length(herbNorm));
      float keepCenter = clamp(1.0 - max(fProtect, hProtect), 0.0, 1.0);
      float plasticWeight = (1.0 - uCollapse * 0.88) * inside * keepCenter;
      vec2 plasticOff = plasticGrad * (0.020 * plasticWeight);
      // Smooth bounded displacement, no discontinuity at the cap.
      plasticOff *= inversesqrt(1.0 + dot(plasticOff,plasticOff)*11500.0);

      // 2. 实时指压局部变形（脆壳边缘利落；软泥手作袋深沉圆润 + 边缘软隆起）
      vec2 totalOffset = plasticOff;
      float weight = 0.;
      float rawShadow = 0.0;
      float rawFlat = 0.0;
      float rawContact = 0.0;
      float rawEdgeHi = 0.0;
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

        if (rn < 2.2) {
          float falloff = exp(-rn * rn * (2.08 - 0.30 * dentSoft));
          float kBase = (0.35 + 0.11 * dentSoft) * depth * inside;
          weight += depth * falloff;
          totalOffset -= vec2(diff.x * 1.14, diff.y * 0.92) * (kBase * falloff);

          float flatPad = 1.0 - smoothstep(0.14, 1.12, rn);
          float rimCenter = mix(0.76, 0.96, dentSoft);
          float rimWidth  = mix(0.24, 0.46, dentSoft);
          float rim=(rn-rimCenter)/rimWidth;
          float softRim = exp(-rim*rim);
          float lightDot = dot(normalize(metric + vec2(0.0001)), normalize(vec2(0.65, 0.76)));

          rawFlat   += flatPad * depth * inside;
          rawShadow += softRim * (0.105 + 0.032 * (1.0 - dentSoft)) * depth * inside * (0.55 + 0.45 * max(0.0, -lightDot));
          rawEdgeHi += softRim * (0.08 + 0.055 * (1.0 - dentSoft)) * depth * inside * max(0.0, lightDot);
          rawContact += exp(-rn * rn * 2.1) * contact * inside;
          rawSnap += exp(-rn * rn * 2.6) * snapFlash * inside;
        }
      }

      totalOffset /= max(1.0,weight);
      totalOffset *= (1.0-.96*fProtect)*(1.0-.76*hProtect*(1.0-uCollapse));
      totalOffset *= inversesqrt(1.0 + dot(totalOffset,totalOffset)*520.0);

      vec2 sampleUv = clamp(uv + totalOffset, 0.0, 1.0);
      vec4 dmg = texture2D(uDamageTex, sampleUv);
      dmg.rgb *= keepCenter;
      float crush = dmg.r;
      float frac  = dmg.g;
      float knead = dmg.b;

      // 3. 基底：stage-00 完好光滑壳（没按过的部位永远光滑完好！）
      vec4 baseSample=texture2D(uBaseTex,sampleUv);
      vec3 colBase=baseSample.rgb;
      vec3 colFlake = texture2D(uFlakeTex, sampleUv).rgb;
      vec3 colFinal = texture2D(uFinalTex, sampleUv).rgb;
      vec3 col = colBase;

      // 4. 局部递进揭壳（零撕裂、零悬浮碎屑，实体连通的宽扁大理石纹抹茶泥翅膀！）
      if (uCollapse < 0.999 && (crush>0.001 || frac>0.001)) {
        float baseShell = greenShellGate(colBase);
        float bodyReach = smoothstep(0.,.85,baseSample.a);
        float finalShell = smoothstep(-.014, .026, colFinal.g-colFinal.r) * smoothstep(.032,.112,colFinal.g-colFinal.b);
        // The scattered final letters extend beyond the original word on the belly.
        vec2 xy=sampleUv*uRes;
        float wordBand=smoothstep(756.,777.,xy.y)*(1.-smoothstep(866.,886.,xy.y))
                       *(1.-smoothstep(150.,178.,abs(xy.x-468.)));
        float fillLetter=wordBand*(1.-smoothstep(.080,.15,colFinal.g-colFinal.b));
        finalShell=max(finalShell,fillLetter);

        // 高频有机边缘扰动，模拟真实碎壳不规则轮廓
        float nEdge = sin(sampleUv.x * 78.0 + sampleUv.y * 46.0) * 0.04
                    + cos(sampleUv.x * 124.0 - sampleUv.y * 88.0) * 0.028;
        float fPert = frac + nEdge;

        // 4a. 二段：大片薄壳分离塌陷 (stage-06)，严格贴合绿壳本体
        float flakeMask = smoothstep(0.25, 0.59, fPert) * baseShell * inside * keepCenter;
        // 4b. 三段：实心连通的真实 stage-10 宽扁抹茶奶泥翅膀（同时受 bodyReach + 真实 stage-10 泥轮廓约束）
        float wingReach = mix(baseShell,bodyReach,0.74) * smoothstep(0.57, 0.96, fPert) * finalShell;
        // Under the first crack only, expose a small seam of pale filling.
        float seam = smoothstep(.275,.44,frac)*smoothstep(.22,.41,fPert)*.46*baseShell*finalShell;
        float mudMask = clamp(max(seam,wingReach), 0.0, 1.0) * inside * (1.0 - max(fProtect, hProtect));

        if (flakeMask > 0.002) {
          col = mix(col, colFlake, flakeMask);
          vec2 fStep = vec2(2.4 / uRes.x, 2.4 / uRes.y);
          float gL = texture2D(uDamageTex, sampleUv - vec2(fStep.x, 0.0)).g;
          float gR = texture2D(uDamageTex, sampleUv + vec2(fStep.x, 0.0)).g;
          float gU = texture2D(uDamageTex, sampleUv - vec2(0.0, fStep.y)).g;
          float gD = texture2D(uDamageTex, sampleUv + vec2(0.0, fStep.y)).g;
          float edgeBand = clamp((abs(gR - gL) + abs(gD - gU)) * 2.4, 0.0, 1.0) * baseShell * inside * (1.0 - mudMask * 0.5);
          float lDir = clamp((gL - gR) * 0.7 + (gU - gD) * 0.7, -1.0, 1.0);
          col *= (1.0 - edgeBand * 0.24 * max(0.0, -lDir + 0.34));
          col += vec3(0.95, 1.0, 0.89) * edgeBand * 0.13 * max(0.0, lDir);
        }

        if (mudMask > 0.002) {
          // 保留大理石碎壳颗粒感（knead * 0.15），并给泥翅外缘极柔和立体厚度边
          // Keep the stage-10 crumb detail while kneading darker flakes into pale cream.
          float deep = smoothstep(.63,.94,frac);
          vec3 cream = vec3(.753,.807,.574)*(.84+.21*colFinal.g);
          vec3 marbledMud = mix(colFinal,cream,max(fillLetter,deep*(.24+.44*knead)));
          col = mix(col, marbledMud, mudMask);
        }

        // 4c. 不可逆压扁区域的轻微哑光凹陷感
        float flatStay = crush * baseShell * (1.0 - uCollapse * 0.85) * inside;
        col = mix(col, col * 0.96 + vec3(0.04, 0.046, 0.036), flatStay * 0.36);
      }

      // 5. 极细蛋壳级程序脆纹（只留在完好/半裂绿壳上，绝不污染肤色/Herb/白底）
      float crackFade = (1.0 - smoothstep(0.66, 0.95, frac)) * (1.0 - smoothstep(0.15, 0.65, uCollapse));
      if (crackFade > 0.004 && frac>0.003) {
        float cCenter = texture2D(uCrackTex, sampleUv).a;
        vec2 cPx = vec2(1.85 / uRes.x, 1.85 / uRes.y);
        float cL = texture2D(uCrackTex, sampleUv - vec2(cPx.x, 0.0)).a;
        float cR = texture2D(uCrackTex, sampleUv + vec2(cPx.x, 0.0)).a;
        float cU = texture2D(uCrackTex, sampleUv - vec2(0.0, cPx.y)).a;
        float cD = texture2D(uCrackTex, sampleUv + vec2(0.0, cPx.y)).a;
        float cNbr = max(max(cL, cR), max(cU, cD));

        if (cCenter > 0.015 || cNbr > 0.015) {
          float shellGate = greenShellGate(col)*keepCenter;
          float stress = clamp(rawFlat * 0.58 + rawSnap * 0.98 + crush * 0.35, 0.0, 1.0);
          float cAlpha = clamp(max(cCenter, cNbr * (0.34 + 0.36 * stress)), 0.0, 1.0) * crackFade * shellGate * inside;

          if (cAlpha > 0.004) {
            float edgeGrad = clamp(abs(cR - cL) + abs(cD - cU), 0.0, 1.0) * crackFade * shellGate * inside;
            float lightDir = clamp((cL - cR) * 0.7 + (cU - cD) * 0.7, -1.0, 1.0);
            vec3 creamGap = vec3(0.79, 0.86, 0.65);
            float innerDepth = smoothstep(0.06, 0.58, cCenter) * crackFade * shellGate * inside;
            col = mix(col, mix(col * 0.52, creamGap, 0.80), innerDepth * (0.76 + 0.22 * stress));
            col *= (1.0 - edgeGrad * 0.38 * max(0.0, -lightDir + 0.34));
            col += vec3(0.96, 1.0, 0.91) * edgeGrad * (0.24 + 0.32 * stress) * max(0.0, lightDir);
          }
        }
      }

      // 6. 表情独立柔边合成（FACE_EXPR 完整涵盖眉眼与嘴巴，只演戏表情不裂别处）
      if (uCollapse < 0.98) {
        vec2 fn = (sampleUv - uFaceExpr.xy) / uFaceExpr.zw;
        float fDist = length(fn);
        float faceMask = 1.0 - smoothstep(0.79, 1.04, fDist);
        if (faceMask > 0.002) {
          vec3 facePrev = texture2D(uFacePrevTex, sampleUv).rgb;
          vec3 faceCurr = texture2D(uFaceCurrTex, sampleUv).rgb;
          vec3 faceCol = mix(facePrev, faceCurr, smoothstep(.32,.68,uFaceMix));
          float skinKeep = 1.0 - smoothstep(0.18, 0.58, greenShellGate(faceCol));
          col = mix(col, faceCol, faceMask * skinKeep);
        }
      }

      // 7. 酥脆总崩解有机波浪（从最后一击原点向外炸开，经 stage-09 丝滑融进微笑 stage-10）
      if (uCollapse > 0.002) {
        vec2 cDiff = (vUv - uCollapseOrigin);
        cDiff.x *= aspect;
        float dist = length(cDiff);
        float ang = atan(cDiff.y, cDiff.x+0.000001);
        // 轻微不规则有机边（绝非几何圆环按钮波纹！）
        float wobble = 0.045 * sin(ang * 5.0 + 1.2) + 0.03 * cos(ang * 9.0 - 0.7);
        float front = uCollapse * 1.48;
        float waveMid   = 1.0 - smoothstep(front - 0.14, front + 0.04, dist + wobble);
        float waveFinal = 1.0 - smoothstep(front - 0.30, front - 0.04, dist + wobble);

        vec3 colPreFinal = texture2D(uCollapseTex, sampleUv).rgb;
        // Switch whole facial features and lettering together, never bisect them with the wave.
        float guard = max(fProtect,hProtect);
        float arrival = smoothstep(.27,.34,uCollapse);
        vec3 colWave = mix(colPreFinal, colFinal, waveFinal);
        colWave = mix(colWave, colFinal, guard);
        waveMid = mix(waveMid, arrival, guard);
        col = mix(col, colWave, max(waveMid, smoothstep(0.72, 1.0, uCollapse)));
      }

      // 8. 实时指压柔压质感（后期“手作袋”更柔软宽厚）
      float flatAmt = 1.0 - exp(-rawFlat * (0.72 + 0.14 * globalSoft));
      col = mix(col, col * 0.97 + vec3(0.045, 0.05, 0.042), flatAmt * 0.44);
      col *= (1.0 - min(0.15, rawShadow));
      col += vec3(1.0, 0.996, 0.99) * min(0.095, rawEdgeHi);
      col = mix(col, vec3(0.99, 0.995, 0.985), min(0.15, rawContact * 0.14));

      // 待机透明 PVC 袋极柔和斜向扫光（仅待机时偶尔轻轻掠过）
      if (uSheenPos > -1.0 && inside > 0.01) {
        float diag = (vUv.x * 0.85 + vUv.y * 0.55) - uSheenPos;
        float sheen = exp(-diag * diag * 52.0) * 0.065 * inside;
        col += vec3(1.0) * sheen;
      }

      // Fixed heat-weld and zipper, even during the last wave.
      float sleeve = smoothstep(0.0,0.96,inside);
      gl_FragColor = vec4(mix(texture2D(uBaseTex,vUv).rgb,col,sleeve), 1.0);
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
      res: gl.getUniformLocation(prog, 'uRes'),
      pouch: gl.getUniformLocation(prog, 'uPouch'),
      faceExpr: gl.getUniformLocation(prog, 'uFaceExpr'),
      breath: gl.getUniformLocation(prog, 'uBreath'),
      sheenPos: gl.getUniformLocation(prog, 'uSheenPos'),
      shake: gl.getUniformLocation(prog, 'uShake'),
      postMode: gl.getUniformLocation(prog, 'uPostMode'),
      dentPos: gl.getUniformLocation(prog, 'uDentPos'),
      dentData: gl.getUniformLocation(prog, 'uDentData'),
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

  // 三通道局部真实损伤场（480×640，GPU 线性插值 + screen 累加）
  const damageCanvas = document.createElement('canvas');
  damageCanvas.width = DW;
  damageCanvas.height = DH;
  const damageCtx = damageCanvas.getContext('2d', { willReadFrequently: false });
  const damageTex = webgl ? createTexture(webgl.gl, damageCanvas) : null;

  // 极细蛋壳级程序脆纹网络（960×1280）
  const crackCanvas = document.createElement('canvas');
  crackCanvas.width = W;
  crackCanvas.height = H;
  const crackCtx = crackCanvas.getContext('2d');
  const crackTex = webgl ? createTexture(webgl.gl, crackCanvas) : null;

  // WebGL 1: coalesce dirty regions per frame, then upload only the changed patch.
  // A Canvas2D fallback still masks each tap to real shell pixels.
  let layerDirty=true, flatLayer;
  function renderFlat(shX,shY){
    const g=ctx2d;
    if(!flatLayer){
      flatLayer=document.createElement('canvas');
      flatLayer.width=DW;flatLayer.height=DH;
    }
    if(layerDirty){
      const layer=flatLayer.getContext('2d'), rgba=damageCtx.getImageData(0,0,DW,DH), a=rgba.data;
      layer.drawImage(images[0],0,0,DW,DH);
      function mask(image,lo,hi){
        const mask=damageCtx.createImageData(DW,DH);
        for(let y=154;y<518;y++)for(let x=122;x<355;x++){
          const i=(y*DW+x)*4;
          if(shell[2*y*W+x*2]) {
            const word=image===images[8] ? clamp((Math.abs(x-234)-74)/15,0,1)
              +clamp((Math.abs(y-411)-22)/12,0,1) : 1;
            mask.data[i+3]=255*Math.min(1,word)*clamp((a[i+1]-lo)/(hi-lo),0,1);
          }
        }
        scratch.width=DW;scratch.height=DH;crop.putImageData(mask,0,0);
        crop.globalCompositeOperation='source-in';
        crop.drawImage(image,0,0,DW,DH);
        layer.drawImage(scratch,0,0);
      }
      mask(images[5],63,150);mask(images[8],105,212);mask(crackCanvas,0,36);
      layerDirty=false;
    }
    g.save();g.fillStyle='#f8f8f8';g.fillRect(0,0,W,H);g.translate(shX,shY);
    g.drawImage(flatLayer,0,0,W,H);
    g.save();g.beginPath();
    g.ellipse(FACE_EXPR.cx,FACE_EXPR.cy,FACE_EXPR.rx,FACE_EXPR.ry,0,0,Math.PI*2);
    g.clip();g.drawImage(images[state.faceCurrStage],0,0,W,H);g.restore();
    if(state.collapse>0){g.globalAlpha=state.collapse;g.drawImage(images[8],0,0,W,H);g.globalAlpha=1;}
    for(const d of dents)if(d.depth>.01){
      const x=d.x*W,y=d.y*H,r=d.radius*W*.56;
      const grad=g.createRadialGradient(x,y,0,x,y,r);
      grad.addColorStop(0,'rgba(50,62,22,'+(.24*d.depth)+')');
      grad.addColorStop(1,'rgba(50,62,22,0)');g.fillStyle=grad;g.fillRect(x-r,y-r,r*2,r*2);
    }
    g.restore();
  }
  const dirty = new Map();
  const scratch = document.createElement('canvas');
  const crop = scratch.getContext('2d');
  function invalidate(tex, source, x=0, y=0, radius=Infinity) {
    if(!webgl){layerDirty=true;return;}
    const box=dirty.get(tex)||{source,l:source.width,t:source.height,r:0,b:0};
    box.l=Math.max(0,Math.min(box.l,Math.floor(x-radius)));
    box.t=Math.max(0,Math.min(box.t,Math.floor(y-radius)));
    box.r=Math.min(source.width,Math.max(box.r,Math.ceil(x+radius)));
    box.b=Math.min(source.height,Math.max(box.b,Math.ceil(y+radius)));
    dirty.set(tex,box);
  }
  function flushTextures(){
    const gl=webgl.gl;
    for(const [tex,{source,l,t,r,b}] of dirty){
      gl.bindTexture(gl.TEXTURE_2D,tex);
      let image=source;
      if(r-l<source.width || b-t<source.height){
        if(scratch.width!==r-l)scratch.width=r-l;
        if(scratch.height!==b-t)scratch.height=b-t;
        crop.globalCompositeOperation='copy';
        crop.drawImage(source,l,t,r-l,b-t,0,0,r-l,b-t);
        image=scratch;
      }
      gl.texSubImage2D(gl.TEXTURE_2D,0,l,t,gl.RGBA,gl.UNSIGNED_BYTE,image);
    }
    dirty.clear();
  }

  const dents = Array.from({ length: MAX_DENTS }, () => ({
    x: 0.5,
    y: 0.5,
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
    lastDragSoundAt: 0,
    lastDragCrackAt: 0,
    lastDragStampAt: 0,
    lastHoldPulseAt: 0,
    lastDragU: 0,
    lastDragV: 0,
  }));
  let nextDentIdx = 0;
  const activeDents = new Map();

  const reducedMotion = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let rafId = null;

  const dentPosArr = new Float32Array(MAX_DENTS * 4);
  const dentDataArr = new Float32Array(MAX_DENTS * 4);

  const state = {
    ready: false,
    phase: 'idle',
    tapCount: 0,
    coverage: 0,
    facePrevStage: 0,
    faceCurrStage: 0,
    faceMix: 1,
    collapse: 0,
    collapseActive: false,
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

  function isNearBody(x, y) {
    if(isInsideSafeZone(x,y)) return false;
    const n=Math.round(y)*W+Math.round(x);
    return !!(shell[n]||shell[n-9]||shell[n+9]||shell[n-9*W]||shell[n+9*W]);
  }

  /** 分区脆厚参数：叶尖/双手/双脚薄脆先开；肚皮/厚帽略沉更饱满爆浆 */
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
        snapDelay: 0.009,
        fracMult: 1.24,
        crushMult: 1.28,
        radiusBoost: 6,
      };
    }
    return {
      isEdge: false,
      pitch: 0.94,
      snapDelay: 0.021,
      fracMult: 0.96,
      crushMult: 1.04,
      radiusBoost: 12,
    };
  }

  /** 将任意袋内点击映射到最近的可压碎壳体坐标（绝不远距离乱飞到别处） */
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

  /** 在真实落点更新损伤格网并绘制 GPU 三通道局部压扁 + 碎裂 + 揉匀贴图 */
  function applyLocalCrush(px, py, radius, addFrac, addCrush, addKnead, isDrag = false) {
    // 1. 更新 CPU 覆盖率网格（用于精确计算局部音色与真实总覆盖率）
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

    // 2. 绘制 GPU uDamageTex（单层不规则锯齿有机爆裂路径，精准三段递进不瞬间叠满！）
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

    invalidate(damageTex,damageCanvas,dx,dy,dr*1.42+2);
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
    }, 180);
  }

  function bumpProgressPill() {
    els.progressPill.classList.remove('is-bump');
    
    els.progressPill.classList.add('is-bump');
    clearTimeout(state.bumpTimer);
    state.bumpTimer = setTimeout(() => {
      els.progressPill.classList.remove('is-bump');
    }, 150);
  }

  function updateMood(idx, pop = false) {
    const info = STAGES[idx] || STAGES[0];
    els.moodText.textContent = info.mood;
    els.moodDot.style.backgroundColor = info.dot;
    if (pop) {
      els.moodChip.classList.remove('is-pop');
      
      els.moodChip.classList.add('is-pop');
      setTimeout(() => els.moodChip.classList.remove('is-pop'), 220);
    }
  }

  function getExprStageForProgress(coverage, tapCount) {
    if (tapCount <= 0) return 0;
    let best = 1;
    for (let i = 1; i < EXPR_SEQUENCE.length; i++) {
      if (Math.min(tapCount*.16,Math.max(coverage, tapCount / MAX_TAPS_FALLBACK * 0.79)) >= EXPR_SEQUENCE[i].at) best = EXPR_SEQUENCE[i].stageIdx;
    }
    return best;
  }

  function clearDents() {
    for (const d of dents) {
      d.depth = 0;
      d.targetDepth = 0;
      d.peakDepth = 0;
      d.vel = 0;
      d.contact = 0;
      d.residual = 0;
      d.held = false;
      d.snapDelay = 0;
      d.snapFlash = 0;
      d.snapped = true;
      d.isSoftZone = false;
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
    invalidate(damageTex,damageCanvas);
  }

  function clearCracks() {
    crackCtx.clearRect(0, 0, W, H);
    state.crackStamps = 0;
    invalidate(crackTex,crackCanvas);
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

      const w = Math.max(0.55, startWidth * (1 - t * 0.72));
      const alpha = Math.max(0.36, 0.98 - t * 0.44);
      c.strokeStyle = `rgba(255,255,255,${alpha.toFixed(2)})`;
      c.lineWidth = w;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(nx, ny);
      c.stroke();

      if (maxDepth > 0 && i >= 1 && i < segs - 1 && Math.random() < 0.36) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const forkAngle = a + side * rand(0.45, 1.08);
        strokeHairlineBranch(
          c,
          nx,
          ny,
          forkAngle,
          totalLen * rand(0.30, 0.50),
          Math.max(0.58, w * 0.8),
          maxDepth - 1
        );
      }

      x = nx;
      y = ny;
      if (!isNearBody(x, y) || isInsideSafeZone(x, y)) break;
    }
  }

  /** 在精确手指落点画下蛋壳级放射微裂纹（严格受色度门控 + 保护区裁剪） */
  function stampHairlineCrack(tapX, tapY, localFrac, combo = 0, isMicro = false) {
    if (state.crackStamps >= 44) return false;
    if (!isNearBody(tapX, tapY) || isInsideSafeZone(tapX, tapY)) return false;

    crackCtx.save();
    if (!isMicro) {
      crackCtx.fillStyle = 'rgba(255,255,255,0.96)';
      crackCtx.beginPath();
      crackCtx.ellipse(tapX, tapY, rand(1.9, 2.9), rand(1.6, 2.4), rand(0, Math.PI), 0, Math.PI * 2);
      crackCtx.fill();
    }

    const arms = isMicro ? Math.floor(rand(2, 4)) : Math.floor(rand(4, 7) + combo * 1.5);
    const baseAngle = rand(0, Math.PI * 2);
    for (let i = 0; i < arms; i++) {
      const a = baseAngle + (i / arms) * Math.PI * 2 + rand(-0.42, 0.42);
      const len = isMicro ? rand(18, 34) : rand(30, 62) + localFrac * 18 + combo * 10;
      const width = isMicro ? rand(1.05, 1.65) : rand(1.65, 2.55) + localFrac * 0.35;
      strokeHairlineBranch(crackCtx, tapX, tapY, a, len, width, isMicro ? 0 : 1);
    }
    crackCtx.restore();

    state.crackStamps += 1;
    invalidate(crackTex,crackCanvas,tapX,tapY,isMicro?112:208);
    return true;
  }

  function resetGame(playSound = false) {
    clearTimeout(state.verdictTimer);
    setPhase('idle');
    state.tapCount = 0;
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

  /** 两段式手感：完好脆壳=分区抵抗→瞬折→永久塌扁外扩；软泥/手作袋=深沉柔软、指印缓平 */
  function spawnDent(u, v, { localDmg, isFinal, isPostSquish, held, zone }) {
    for(let n=0;n<MAX_DENTS && dents[nextDentIdx].held;n++)nextDentIdx=(nextDentIdx+1)%MAX_DENTS;
    const d = dents[nextDentIdx];
    nextDentIdx = (nextDentIdx + 1) % MAX_DENTS;
    const now = performance.now();
    const clampedU = clamp(u, (POUCH.x1 + 56) / W, (POUCH.x2 - 56) / W);
    const clampedV = clamp(v, (POUCH.y1 + 90) / H, (POUCH.y2 - 48) / H);
    const isSoftZone = isPostSquish || localDmg >= 0.72;
    const baseDelay = zone ? zone.snapDelay : 0.015;

    d.x = clampedU;
    d.y = clampedV;
    d.isSoftZone = isSoftZone;
    d.softnessAtBirth = isPostSquish ? 1.0 : clamp(localDmg, 0, 1);
    d.radius = isFinal ? 0.23 : isSoftZone ? rand(0.175, 0.215) : 0.148 + localDmg * 0.058;
    d.peakDepth = isFinal ? 1.0 : isSoftZone ? 0.92 : 0.78 + localDmg * 0.20;

    if (!isSoftZone && !isFinal && !reducedMotion) {
      d.depth = 0.22 + localDmg * 0.22;
      d.targetDepth = held ? 0.98 : 0.46 + localDmg * 0.20;
      d.snapDelay = baseDelay * (1 - localDmg * 0.58);
      d.snapped = false;
      d.vel = 0.8;
    } else {
      d.depth = isPostSquish ? 0.28 : d.peakDepth;
      d.targetDepth = held ? (isSoftZone ? 1.08 : 0.96) : (isFinal ? 0.48 : 0.58);
      d.snapDelay = 0;
      d.snapped = true;
      d.vel = isSoftZone ? 1.8 : 2.8;
    }

    d.contact = held ? 0.94 : 0.72;
    // 不可逆留印感：软泥手作袋留浅印更久（1.0–1.5s 柔和抚平）
    d.residual = isSoftZone ? 0.58 : 0.34 + localDmg * 0.22;
    d.outside=false;
    d.held = held;
    d.birth = now;
    d.snapFlash = isSoftZone ? 0.16 : 1.0;
    d.lastDragSoundAt = now;
    d.lastDragCrackAt = now;
    d.lastDragStampAt = now;
    d.lastHoldPulseAt = now + 180;
    d.lastPrintU=clampedU;d.lastPrintV=clampedV;
    d.lastDragU = clampedU;
    d.lastDragV = clampedV;
    return d;
  }

  function triggerDirectionalShake(u, v, amp, dur) {
    if (reducedMotion || !audio.hapticEnabled) {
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
      // A short compositor impulse independent of WebGL frame time. No scale.
      const p = Math.min(4.2,amp * .98);
      state.pulse?.cancel();
      state.pulse = els.canvas.animate([0,1,-.57,.24,0].map((k,i)=>({
        transform: 'translate3d('+(-k*p*(u-.5)*2)+'px,'+(k*p)+'px,0)',
        offset: [0,.12,.36,.63,1][i]
      })), {duration:dur>.2?162:108,easing:'linear'});
      amp*=.35;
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

  function pressAt(u, v, pointerId = null) {
    if (!state.ready) return;

    if (!isInsidePouchUv(u, v)) {
      // The surroundings and the seal are inert.
      return;
    }

    const px = u * W;
    const py = v * H;
    if(state.phase!=='done' && state.phase!=='settling' && !isNearBody(px,py))return;
    ensureLoop();
    if (audio.enabled) audio.unlock();
    const pan = clamp((u - 0.5) * 1.15, -0.65, 0.65);

    // 终局“手作袋”揉泥模式：柔和深按、慢沉留印、双指夹捏更饱满
    const isPinch = pointerId !== null && activeDents.size >= 1;
    if (state.phase === 'done' || state.phase === 'settling') {
      const dent = spawnDent(u, v, { localDmg: 1, isFinal: false, isPostSquish: true, held: pointerId !== null, zone: null });
      if (pointerId !== null) activeDents.set(pointerId, dent);
      const haptic = audio.triggerHaptic(1, true, { localDamage: 1, isPinch });
      audio.playStageTap(1, true, { pan, localDamage: 1, isPinch });
      triggerDirectionalShake(u, v, haptic.shakeAmp * 0.48, 0.09);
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

    // 计算连击加速爽感（< 380ms 连续猛捏升调+加速碎裂）
    const dtTap = state.lastTapTime > 0 ? (now - state.lastTapTime) : 9999;
    state.combo = dtTap < 380 ? clamp(state.combo + 0.25, 0, 1) : Math.max(0, state.combo - 0.35);
    state.lastTapTime = now;
    state.tapCount += 1;

    // 采样点击位置当前的真实局部状态与分区薄厚（边角先脆、躯干更厚实）
    const beforeDmg = sampleLocalDamageAt(px, py);
    const localBefore = beforeDmg.frac;
    const zone = getZoneProfile(px, py);
    const pinchBoost = isPinch ? 1.22 : 1.0;

    // 严格只在你点中的局部施加压扁、裂纹与外扩抹茶泥翅膀！
    const crushRadius = (88 + zone.radiusBoost + state.combo * 14 + (localBefore < 0.3 ? 6 : 20)) * (isPinch ? 1.14 : 1.0);
    const addFrac = (localBefore < 0.30 ? 0.34 : (localBefore < 0.64 ? 0.32 + state.combo * 0.035 : 0.26)) * zone.fracMult * pinchBoost;
    const addCrush = (localBefore < 0.5 ? 0.54 : 0.38) * zone.crushMult * pinchBoost;
    const addKnead = localBefore >= 0.62 ? 0.36 : 0.08;
    const crossedMud = localBefore < 0.66 && (localBefore + addFrac) >= 0.66;

    if (isNearBody(px, py) && (localBefore < .995 || beforeDmg.knead < .99)) {
      applyLocalCrush(px, py, crushRadius, addFrac, addCrush, addKnead, false);
    }

    // 在精确落点刻画蛋壳微裂纹（仅完好/半裂绿壳，绝不飞去别处）
    if (localBefore < 0.72) {
      stampHairlineCrack(px, py, localBefore, state.combo, false);
    }

    // 表情独立演戏（绝不带动身体别处提前裂开！）
    const nextExpr = getExprStageForProgress(state.coverage, state.tapCount);
    if (nextExpr !== state.faceCurrStage) {
      state.facePrevStage = state.faceCurrStage;
      state.faceCurrStage = nextExpr;
      state.faceMix = 0;
      updateMood(nextExpr, true);
    }

    const isFinal =
      (state.coverage >= COLLAPSE_COVERAGE && state.tapCount >= MIN_TAPS_TO_COLLAPSE) ||
      state.tapCount >= MAX_TAPS_FALLBACK;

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
  }

  function releasePointer(pointerId, silent = false) {
    const isPost = state.phase === 'done' || state.phase === 'settling';

    const finishOne = (d) => {
      if (!silent && d.held && performance.now() - d.birth > 55) {
        const pan = clamp((d.x - 0.5) * 1.15, -0.65, 0.65);
        const dmg = isPost ? 1 : sampleLocalDamageAt(d.x * W, d.y * H).frac;
        audio.playRelease(dmg, isPost, pan);
        if (!isPost && dmg > 0.08 && dmg < 0.72) {
          audio.triggerMicroHaptic('release');
        }
      }
      d.held = false;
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
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    if (state.ready) {
      update(dt, now);
      render(now);
    }
    if (state.faceMix<1 || state.shakeTime>0 || (state.collapseActive && state.collapse<1) || dents.some(d=>d.held||d.depth>0.0005||d.targetDepth>0.0005||d.contact>0.001||d.snapFlash>0.002)) rafId=requestAnimationFrame(tick);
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
    if (state.shakeTime > 0) {
      state.shakeTime = Math.max(0, state.shakeTime - dt);
    }

    for (const d of dents) {
      if (d.depth <= 0.0005 && d.targetDepth <= 0.0005 && d.contact <= 0.001 && d.snapFlash <= 0.002) {
        d.depth = 0;
        d.contact = 0;
        d.snapFlash = 0;
        continue;
      }

      if (!d.snapped) {
        d.snapDelay -= dt;
        if (d.snapDelay <= 0) {
          d.snapped = true;
          d.depth = Math.max(d.depth, d.peakDepth * 0.90);
          d.vel = 4.6;
          d.snapFlash = 1.0;
        }
      }

      if (d.snapFlash > 0) {
        d.snapFlash = Math.max(0, d.snapFlash - dt * 7.0);
      }

      const age = (now - d.birth) / 1000;
      if (!d.held) {
        // 软泥手作袋缓慢 1.0–1.5s 柔和抚平！
        const linger = d.isSoftZone ? 1.36 : 0.88;
        const f = clamp((age - 0.14) / (linger - 0.14), 0, 1);
        d.targetDepth = d.residual * (1 - f*f*(3-2*f));
        d.contact = Math.max(0, d.contact - dt * (age > 0.16 ? 3.2 : 0.6));
      } else {
        d.contact = Math.min(0.96, d.contact + dt * 4.5);
        // 长按持续压扁外推（超过 180ms 每 115ms 缓慢塌平挤出，告别硬袋“摁不到底”！）
        const isPost = state.phase === 'done' || state.phase === 'settling';
        if (!d.outside && state.phase === 'playing' && now >= d.lastHoldPulseAt) {
          const px = d.x * W;
          const py = d.y * H;
          d.lastHoldPulseAt = now + 115;
          if (isNearBody(px, py)) {
            const local = sampleLocalDamageAt(px, py);
            const pan = clamp((d.x - 0.5) * 1.15, -0.65, 0.65);
            if (local.knead<.985) applyLocalCrush(px, py, 80, 0.12, 0.22, 0.08, true);
            d.isSoftZone = local.frac >= 0.70;
            d.snapFlash = Math.max(d.snapFlash, d.isSoftZone ? 0.14 : 0.44);
            d.targetDepth = Math.min(1.08, d.targetDepth + 0.02);
            audio.playHoldCreep(local.frac, false, pan);
            audio.triggerMicroHaptic('drag');

            const nextExpr = getExprStageForProgress(state.coverage, state.tapCount);
            if (nextExpr !== state.faceCurrStage) {
              state.facePrevStage = state.faceCurrStage;
              state.faceCurrStage = nextExpr;
              state.faceMix = 0;
              updateMood(nextExpr, true);
            }
            if (state.coverage >= COLLAPSE_COVERAGE && state.tapCount >= MIN_TAPS_TO_COLLAPSE) {
              triggerGrandCollapse(d.x, d.y);
              audio.playStageTap(1, false, { isFinal: true, pan, localDamage: local.frac });
              audio.triggerHaptic(1, false, { isFinal: true });
            }
          }
        } else if (!d.outside && isPost && now >= d.lastHoldPulseAt + 140) {
          d.lastHoldPulseAt = now + 260;
          d.targetDepth = Math.min(1.12, d.targetDepth + 0.015);
          const pan = clamp((d.x - 0.5) * 1.15, -0.65, 0.65);
          audio.playHoldCreep(1, true, pan);
        }
      }

      const stiffness = d.held ? (d.isSoftZone ? 160 : 280) : (d.isSoftZone ? 72 : 165);
      const damping = d.held ? (d.isSoftZone ? 20 : 23) : (d.isSoftZone ? 14 : 16);
      const acc = stiffness * (d.targetDepth - d.depth) - damping * d.vel;
      d.vel += acc * dt;
      d.depth = clamp(d.depth + d.vel * dt, 0, 1.15);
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
      const quality = Math.min(2,Math.max(1.55,window.devicePixelRatio||1));
      const w = Math.min(W, Math.max(320,Math.round(els.canvas.clientWidth*quality/3)*3));
      if (els.canvas.width!==w) {els.canvas.width=w;els.canvas.height=w*4/3;}
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      flushTextures();

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, textures[0]); // stage-00
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, textures[5]); // stage-06
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, textures[8]); // stage-10
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, textures[state.facePrevStage]);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, textures[state.faceCurrStage]);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, damageTex);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, crackTex);
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, textures[7]); // stage-09

      gl.uniform1f(uniforms.faceMix, state.faceMix);
      gl.uniform1f(uniforms.collapse, state.collapse);
      gl.uniform2f(uniforms.collapseOrigin, state.collapseOriginX, state.collapseOriginY);
      gl.uniform1f(uniforms.coverage, state.coverage);
      gl.uniform1f(uniforms.postMode, (state.phase === 'done' || state.phase === 'settling') ? 1.0 : 0.0);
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
        dentPosArr[o] = d.x;
        dentPosArr[o + 1] = d.y;
        dentPosArr[o + 2] = d.snapFlash;
        dentPosArr[o + 3] = d.softnessAtBirth;
        dentDataArr[o] = d.radius;
        dentDataArr[o + 1] = d.depth;
        dentDataArr[o + 2] = d.contact;
        dentDataArr[o + 3] = d.held ? 1 : 0;
      }
      gl.uniform4fv(uniforms.dentPos, dentPosArr);
      gl.uniform4fv(uniforms.dentData, dentDataArr);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (ctx2d) {
      renderFlat(shX,shY);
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
      pressAt(u, v, ev.pointerId);
    });

    els.canvas.addEventListener('pointermove', (ev) => {
      const dent = activeDents.get(ev.pointerId);
      if (!dent) return;
      const { u, v } = getUvFromEvent(ev);
      if (!isInsidePouchUv(u, v)) {
        dent.outside=true;
        return;
      }
      dent.outside=false;

      dent.x = clamp(u, (POUCH.x1 + 56) / W, (POUCH.x2 - 56) / W);
      dent.y = clamp(v, (POUCH.y1 + 90) / H, (POUCH.y2 - 48) / H);

      const now = performance.now();
      const moved = Math.hypot(dent.x - dent.lastDragU, dent.y - dent.lastDragV);
      const isPost = state.phase === 'done' || state.phase === 'settling';
      const px = dent.x * W;
      const py = dent.y * H;

      if (!isPost && !isNearBody(px,py)) return;
      if (moved >= 0.022 && now - dent.lastDragSoundAt >= 72) {
        const local = isPost ? { frac: 1 } : sampleLocalDamageAt(px, py);
        const pan = clamp((dent.x - 0.5) * 1.15, -0.65, 0.65);
        audio.playDragRub(local.frac, isPost, pan);
        audio.triggerMicroHaptic('drag');
        dent.lastDragSoundAt = now;
        dent.lastDragU = dent.x;
        dent.lastDragV = dent.y;
        dent.isSoftZone = isPost || local.frac >= 0.72;
        if(isPost && !reducedMotion){
          // Leave a short, fading track rather than moving the only print.
          const trail=dents.find(v=>!v.held && v.depth<.025);
          if(trail)Object.assign(trail,{x:dent.lastPrintU??dent.x,y:dent.lastPrintV??dent.y,
            depth:.34,radius:.121,targetDepth:.24,residual:.24,contact:0,vel:0,snapped:true,snapFlash:0,softnessAtBirth:1,isSoftZone:true,birth:now-160});
          dent.lastPrintU=dent.x;dent.lastPrintV=dent.y;
        }
        dent.snapFlash = Math.max(dent.snapFlash, dent.isSoftZone ? 0.12 : 0.52);

        // 拖动直接压扁/拉裂沿途绿壳！
        if (!isPost && isNearBody(px, py) && now - dent.lastDragStampAt >= 90) {
          applyLocalCrush(px, py, 64, 0.20, 0.24, 0.20, true);
          const nextExpr = getExprStageForProgress(state.coverage, state.tapCount);
          if (nextExpr !== state.faceCurrStage) {
            state.facePrevStage = state.faceCurrStage;
            state.faceCurrStage = nextExpr;
            state.faceMix = 0;
            updateMood(nextExpr, true);
          }
          dent.lastDragStampAt = now;

          if (local.frac < 0.75 && now - dent.lastDragCrackAt >= 130) {
            stampHairlineCrack(px, py, local.frac, state.combo, true);
            dent.lastDragCrackAt = now;
          }

          if (state.coverage >= COLLAPSE_COVERAGE && state.tapCount >= MIN_TAPS_TO_COLLAPSE) {
            triggerGrandCollapse(dent.x, dent.y);
            audio.playStageTap(1, false, { isFinal: true, pan, localDamage: local.frac });
            audio.triggerHaptic(1, false, { isFinal: true });
          }
        }
      }
    });

    els.canvas.addEventListener('pointerup', ev=>{
      if(ev.isTrusted && activeDents.has(ev.pointerId)){
        if(audio.enabled && audio.ctx?.state!=='running') audio.unlock();
        if(ev.pointerType==='touch') audio.touchFeedback();
      }
      releasePointer(ev.pointerId,false);
    });
    els.canvas.addEventListener('pointercancel', (ev) => releasePointer(ev.pointerId, true));
    els.canvas.addEventListener('lostpointercapture',ev=>releasePointer(ev.pointerId,true));
    window.addEventListener('blur', () => releasePointer(null, true));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        releasePointer(null, true);
        if(rafId!==null)cancelAnimationFrame(rafId);
        rafId=null;
      }
      else ensureLoop();
    });

    window.addEventListener('keydown', (ev) => {
      if (ev.code === 'Space' || ev.code === 'Enter') {
        if (ev.repeat) return;
        if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
        ev.preventDefault();
        if (state.phase === 'done' && performance.now() >= state.verdictUnlockedAt) {
          resetGame(true);
        } else {
          // 键盘盲按时自动挑还没压扁的绿壳格点，确保手感爽快不空敲
          const uncrushed = COVERAGE_CELLS.filter((c) => c.frac < 0.72);
          const pick = uncrushed.length
            ? uncrushed[Math.floor(Math.random() * uncrushed.length)]
            : COVERAGE_CELLS[0];
          if (!pick) return;
          pressAt(pick.x / W, pick.y / H, null);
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
      if(!audio.hapticEnabled){
        state.shakeTime=0;
        state.pulse?.cancel();
        if(audio.canVibrate) try {navigator.vibrate(0)} catch {}
      }
      els.btnHaptic.setAttribute('aria-pressed', String(audio.hapticEnabled));
      if (audio.hapticEnabled) {
        if (audio.canVibrate) {
          try { navigator.vibrate([12, 18, 10]); } catch {}
          showToast('已开启震动反馈', 1300);
        } else {
          audio.touchFeedback();
          showToast(audio.canSwitch ? '已尝试系统轻触反馈，强度由系统决定' : reducedMotion ? '浏览器没有震动接口，已减少动态效果' : '当前浏览器使用轻微屏震', 2200);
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
    window.addEventListener("resize",ensureLoop);
    resetGame(false);
    try {
      const stageImgs = await Promise.all(STAGES.map((s) => loadImage(s.src)));
      stageImgs.forEach((img, i) => {
        images[i] = img;
        if (webgl && i!==2 && i!==4) textures[i] = createTexture(webgl.gl, img);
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
