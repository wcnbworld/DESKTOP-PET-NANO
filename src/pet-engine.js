(() => {
  const tauri = window.__TAURI__;
  const invoke = tauri?.core?.invoke;
  const listen = tauri?.event?.listen;

  const canvas = document.getElementById("petCanvas");
  const ctx = canvas.getContext("2d");
  const bubbleEl = document.getElementById("bubble");
  const ctxMenu = document.getElementById("ctxMenu");

  const DEFAULT_STORE = {
    settings: {
      size: 168,
      opacity: 1.0,
      eyeTracking: true,
      naturalBlink: true,
      wander: true,
      edgeSnap: true,
      expressions: true,
      idleSaccade: true,
    },
    persona: {
      name: "麦穗",
      prompt: "你是住在用户电脑桌面上的可爱桌宠少女“麦穗”，戴着麦穗发夹和豆绿色蝴蝶结。说话自然、简短、有陪伴感，偶尔有点小脾气但很关心主人。回复控制在 1-3 句以内，适合桌宠气泡显示。",
    },
    api: {
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "",
      model: "gemini-4-hydrogen",
    },
    memories: [],
    chatHistory: [],
  };

  let store = structuredClone(DEFAULT_STORE);
  let manifest = null;
  const images = new Map();
  let assetsReady = false;

  // Window & screen geometry (physical pixels for OS placement, logical for CSS)
  let workArea = { left: 0, top: 0, right: 1920, bottom: 1040, width: 1920, height: 1040, scale: 1 };
  let winLogicalW = 320;
  let winLogicalH = 340;
  let winPhysX = 1520;
  let winPhysY = 660;

  // Chibi Live2D state
  const state = {
    t: 0,
    // Look vector [-1, 1]
    lookX: 0,
    lookY: 0,
    targetLookX: 0,
    targetLookY: 0,
    lastCursorMoveAt: 0,
    nextSaccadeAt: 2.8,
    saccadeX: 0,
    saccadeY: 0,

    // Stance: 'front' | 'left' | 'right'
    stance: "front",
    stanceHoldUntil: 0,

    // Edge dock: null | { side: 0(left)|1(right), stage: 'head'|'half', popAnim: 0 }
    dock: null,
    dockSlide: 0, // 0 = head peek, 1 = half peek, 2 = full out

    // Blink
    blinkAmt: 0,
    nextBlinkAt: 2.6,
    blinkPhase: 0, // 0 idle, >0 closing/opening
    doubleBlink: false,

    // Expression: 'neutral' | 'happy' | 'impatient' | 'angry' | 'disgust' | 'sleepy'
    expr: "neutral",
    exprUntil: 0,

    // Eating cookie animation
    eating: false,
    eatStart: 0,
    eatDuration: 3.4,
    crumbs: [],

    // Springs for bow & wheat clip
    bowAngle: 0,
    bowVel: 0,
    wheatAngle: 0,
    wheatVel: 0,

    // Drag & inertia
    dragging: false,
    dragStartScreenX: 0,
    dragStartScreenY: 0,
    dragStartWinX: 0,
    dragStartWinY: 0,
    dragTilt: 0,
    dragMoved: false,
    lastDragX: 0,

    // Tap combo
    tapCount: 0,
    lastTapAt: 0,
    clickTimer: null,

    // 2D ballistic jump wandering
    hop: null, // { startT, dur, sx, sy, tx, ty, arcH, dir }
    nextWanderAt: 6.5,

    // Speech bubble
    bubbleOpen: false,
    bubbleTimer: null,

    // Context menu
    menuOpen: false,
  };

  // Cached head bounding box in logical CSS pixels for hit-testing
  let headBox = { x: 60, y: 120, w: 200, h: 200 };
  let lastHitSync = "";

  const VOICE_LINES = {
    happy: [
      "嘿嘿，摸摸头最舒服啦～",
      "今天也在认真工作吗？我陪着你！",
      "麦穗发夹晃来晃去的，心情变好了！",
      "被你点到啦，给你加满元气！",
    ],
    impatient: [
      "喂喂，一直戳我干嘛呀……",
      "再戳我就要把发夹藏起来咯！",
      "好痒好痒，先停一下嘛。",
    ],
    angry: [
      "哼！不理你三秒钟！",
      "再戳我就把你的鼠标叼走！",
      "气鼓鼓……除非给我小饼干！",
    ],
    eat: [
      "咔嚓咔嚓……黄油味的小饼干真香！",
      "唔姆唔姆，最喜欢你投喂啦！",
      "脆脆的！感觉又充满电了～",
    ],
    dock: [
      "我先趴在屏幕边上偷偷看你～",
      "躲在边边休息一会儿，有事点我哦。",
    ],
    peek: [
      "探个头看看你在干嘛……",
      "被你发现我在偷看啦！",
    ],
    popout: [
      "咻——我又跳出来啦！",
      "活动一下筋骨，继续陪你！",
    ],
    sleepy: [
      "呼……夜深了，你也早点休息哦……",
    ],
  };

  function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function deepMergeStore(raw) {
    const out = structuredClone(DEFAULT_STORE);
    if (!raw || typeof raw !== "object") return out;
    if (raw.settings) Object.assign(out.settings, raw.settings);
    if (raw.persona) Object.assign(out.persona, raw.persona);
    if (raw.api) Object.assign(out.api, raw.api);
    if (Array.isArray(raw.memories)) out.memories = raw.memories;
    if (Array.isArray(raw.chatHistory)) out.chatHistory = raw.chatHistory;
    return out;
  }

  function showBubble(text, ms = 4200) {
    if (!text) return;
    bubbleEl.textContent = text;
    bubbleEl.classList.add("show");
    state.bubbleOpen = true;
    clearTimeout(state.bubbleTimer);
    state.bubbleTimer = setTimeout(() => {
      hideBubble();
    }, ms);
    syncHitZone(true);
  }

  function hideBubble() {
    bubbleEl.classList.remove("show");
    state.bubbleOpen = false;
    clearTimeout(state.bubbleTimer);
    syncHitZone(true);
  }

  function syncHitZone(force = false) {
    if (!invoke) return;
    let bx = 0, by = 0, bw = 0, bh = 0;
    let bubbleOrMenu = false;

    if (state.menuOpen) {
      const r = ctxMenu.getBoundingClientRect();
      bx = r.left - 4;
      by = r.top - 4;
      bw = r.width + 8;
      bh = r.height + 8;
      bubbleOrMenu = true;
    } else if (state.bubbleOpen) {
      const r = bubbleEl.getBoundingClientRect();
      bx = r.left - 4;
      by = r.top - 4;
      bw = r.width + 8;
      bh = r.height + 14;
      bubbleOrMenu = true;
    }

    const zone = {
      x: Math.round(headBox.x),
      y: Math.round(headBox.y),
      w: Math.round(headBox.w),
      h: Math.round(headBox.h),
      bubble_open: bubbleOrMenu,
      bx: Math.round(bx),
      by: Math.round(by),
      bw: Math.round(bw),
      bh: Math.round(bh),
      dragging: state.dragging || state.menuOpen,
    };
    const sig = JSON.stringify(zone);
    if (!force && sig === lastHitSync) return;
    lastHitSync = sig;
    invoke("update_hit_zone", { zone }).catch(() => {});
  }

  async function refreshWorkArea() {
    if (!invoke) return;
    try {
      workArea = await invoke("get_work_area");
    } catch (_) {}
  }

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    winLogicalW = window.innerWidth || 320;
    winLogicalH = window.innerHeight || 340;
    canvas.width = Math.round(winLogicalW * dpr);
    canvas.height = Math.round(winLogicalH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  async function applySizeAndBounds() {
    const size = clamp(Number(store.settings.size) || 168, 100, 240);
    const targetW = Math.round(Math.max(280, size + 120));
    const targetH = Math.round(Math.max(300, size + 145));
    const scale = workArea.scale || window.devicePixelRatio || 1;
    if (invoke && (Math.abs(targetW - winLogicalW) > 2 || Math.abs(targetH - winLogicalH) > 2)) {
      winLogicalW = targetW;
      winLogicalH = targetH;
      const physW = Math.round(targetW * scale);
      const physH = Math.round(targetH * scale);
      winPhysX = clamp(winPhysX, workArea.left, workArea.right - physW);
      winPhysY = clamp(winPhysY, workArea.top, workArea.bottom - physH);
      await invoke("set_pet_bounds", {
        x: Math.round(winPhysX),
        y: Math.round(winPhysY),
        w: physW,
        h: physH,
      }).catch(() => {});
      resizeCanvas();
    }
    canvas.style.opacity = String(clamp(Number(store.settings.opacity) || 1, 0.35, 1));
  }

  async function moveWindowPhys(px, py, allowEdgeBleed = false) {
    const scale = workArea.scale || 1;
    const physW = Math.round(winLogicalW * scale);
    const physH = Math.round(winLogicalH * scale);
    if (!allowEdgeBleed) {
      px = clamp(px, workArea.left - Math.round(40 * scale), workArea.right - physW + Math.round(40 * scale));
      py = clamp(py, workArea.top - Math.round(40 * scale), workArea.bottom - physH + Math.round(24 * scale));
    }
    winPhysX = Math.round(px);
    winPhysY = Math.round(py);
    if (invoke) {
      invoke("set_pet_position", { x: winPhysX, y: winPhysY }).catch(() => {});
    }
  }

  async function loadAssets() {
    const resp = await fetch("assets/chibi-head-live2d/manifest.json");
    manifest = await resp.json();
    const toLoad = [];
    for (const layer of manifest.layers) {
      toLoad.push({ key: layer.id, src: `assets/chibi-head-live2d/${layer.file}` });
    }
    for (const sideKey of ["turnRight", "turnLeft"]) {
      const s = manifest[sideKey];
      toLoad.push({ key: `${sideKey}_base`, src: `assets/chibi-head-live2d/${s.baseFile}` });
      toLoad.push({ key: `${sideKey}_iris`, src: `assets/chibi-head-live2d/${s.irisFile}` });
      toLoad.push({ key: `${sideKey}_lash`, src: `assets/chibi-head-live2d/${s.lashFile}` });
    }
    await Promise.all(
      toLoad.map(
        (item) =>
          new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
              images.set(item.key, img);
              resolve();
            };
            img.onerror = () => resolve();
            img.src = item.src;
          })
      )
    );
    assetsReady = true;
  }

  function triggerExpression(expr, duration = 2.8, line = null) {
    if (!store.settings.expressions && expr !== "neutral") {
      if (line) showBubble(line);
      return;
    }
    state.expr = expr;
    state.exprUntil = state.t + duration;
    if (!state.dock && (expr === "happy" || expr === "angry" || expr === "impatient")) {
      state.stance = "front";
      state.stanceHoldUntil = state.t + duration + 0.6;
    }
    if (line) showBubble(line);
  }

  function startEating() {
    if (state.dock) {
      popOutFromDock(false);
    }
    state.eating = true;
    state.eatStart = state.t;
    state.crumbs = [];
    state.stance = "front";
    state.stanceHoldUntil = state.t + state.eatDuration + 1.0;
    state.hop = null;
    showBubble(pick(VOICE_LINES.eat), 3800);
  }

  function dockToSide(side, stage = "head", silent = false) {
    state.hop = null;
    state.eating = false;
    state.dock = { side, stage };
    state.dockSlide = stage === "head" ? 0 : 1;
    const scale = workArea.scale || 1;
    const physW = Math.round(winLogicalW * scale);
    const physH = Math.round(winLogicalH * scale);
    const targetX = side === 0 ? workArea.left : workArea.right - physW;
    const targetY = clamp(winPhysY, workArea.top + Math.round(20 * scale), workArea.bottom - physH - Math.round(20 * scale));
    moveWindowPhys(targetX, targetY, true);
    if (!silent) {
      showBubble(stage === "head" ? pick(VOICE_LINES.dock) : pick(VOICE_LINES.peek), 3200);
    }
  }

  function popOutFromDock(speak = true) {
    if (!state.dock) return;
    const side = state.dock.side;
    state.dock = null;
    state.stance = side === 0 ? "right" : "left";
    state.stanceHoldUntil = state.t + 2.2;
    const scale = workArea.scale || 1;
    const hopDist = Math.round(88 * scale);
    const tx = side === 0 ? winPhysX + hopDist : winPhysX - hopDist;
    startHopTo(tx, winPhysY, 0.48, 34 * scale);
    triggerExpression("happy", 2.0, speak ? pick(VOICE_LINES.popout) : null);
  }

  function toggleDock() {
    if (!state.dock) {
      const midX = (workArea.left + workArea.right) / 2;
      const side = winPhysX + (winLogicalW * (workArea.scale || 1)) / 2 < midX ? 0 : 1;
      dockToSide(side, "head");
    } else if (state.dock.stage === "head") {
      state.dock.stage = "half";
      showBubble(pick(VOICE_LINES.peek), 2600);
    } else {
      popOutFromDock(true);
    }
  }

  function startHopTo(tx, ty, dur = 0.62, arcH = 42) {
    const scale = workArea.scale || 1;
    const physW = Math.round(winLogicalW * scale);
    const physH = Math.round(winLogicalH * scale);
    const clampedX = clamp(tx, workArea.left + Math.round(16 * scale), workArea.right - physW - Math.round(16 * scale));
    const clampedY = clamp(ty, workArea.top + Math.round(24 * scale), workArea.bottom - physH - Math.round(12 * scale));
    const dx = clampedX - winPhysX;
    state.hop = {
      startT: state.t,
      dur,
      sx: winPhysX,
      sy: winPhysY,
      tx: clampedX,
      ty: clampedY,
      arcH,
    };
    if (Math.abs(dx) > 12 * scale) {
      state.stance = dx > 0 ? "right" : "left";
      state.stanceHoldUntil = state.t + dur + 1.8 + Math.random() * 2.5;
    }
  }

  function scheduleNextWander() {
    state.nextWanderAt = state.t + 4.8 + Math.random() * 6.5;
  }

  function triggerWanderHop() {
    if (!store.settings.wander || state.dragging || state.dock || state.eating || state.menuOpen) {
      scheduleNextWander();
      return;
    }
    const scale = workArea.scale || 1;
    // 2D ballistic jump: short horizontal (40-85px) + vertical (50-100px) hops
    const mode = Math.random();
    let dx = 0;
    let dy = 0;
    if (mode < 0.45) {
      // Horizontal hop
      const mag = (40 + Math.random() * 45) * scale;
      dx = (Math.random() < 0.5 ? -1 : 1) * mag;
      dy = (Math.random() - 0.5) * 28 * scale;
    } else if (mode < 0.80) {
      // Diagonal / vertical hop (up or down!)
      const magX = (32 + Math.random() * 48) * scale;
      const magY = (50 + Math.random() * 50) * scale;
      dx = (Math.random() < 0.5 ? -1 : 1) * magX;
      dy = (Math.random() < 0.5 ? -1 : 1) * magY;
    } else {
      // In-place playful stance turn
      const stances = ["front", "left", "right"];
      state.stance = pick(stances);
      state.stanceHoldUntil = state.t + 3.5 + Math.random() * 3.5;
      scheduleNextWander();
      return;
    }

    const physW = Math.round(winLogicalW * scale);
    const physH = Math.round(winLogicalH * scale);
    if (winPhysX + dx < workArea.left + 20 * scale || winPhysX + dx > workArea.right - physW - 20 * scale) {
      dx = -dx;
    }
    if (winPhysY + dy < workArea.top + 28 * scale || winPhysY + dy > workArea.bottom - physH - 16 * scale) {
      dy = -dy;
    }
    const arc = (28 + Math.random() * 24) * scale;
    startHopTo(winPhysX + dx, winPhysY + dy, 0.58 + Math.random() * 0.14, arc);
    scheduleNextWander();
  }

  // ---- Drawing Helpers ----
  function drawLayer(id, dx = 0, dy = 0, rot = 0, sx = 1, sy = 1) {
    const layer = manifest.layers.find((l) => l.id === id);
    const img = images.get(id);
    if (!layer || !img) return;
    ctx.save();
    ctx.translate(layer.pivotX + dx, layer.pivotY + dy);
    if (rot !== 0) ctx.rotate(rot);
    if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
    ctx.drawImage(img, layer.x - layer.pivotX, layer.y - layer.pivotY, layer.w, layer.h);
    ctx.restore();
  }

  function drawFrontEyes(lookX, lookY, blinkAmt, expr) {
    const irisMaxX = 24;
    const irisMaxY = 17;
    const ix = clamp(lookX, -1, 1) * irisMaxX;
    const iy = clamp(lookY, -1, 1) * irisMaxY;

    // Right eye (viewer left, center 440, 775) & Left eye (viewer right, center 774, 778)
    const eyes = [
      { white: "04_eye_white_R", iris: "05_eye_iris_R", lash: "06_eyelash_R", cx: 440, cy: 775, rx: 86, ry: 74, dir: -1 },
      { white: "07_eye_white_L", iris: "08_eye_iris_L", lash: "09_eyelash_L", cx: 774, cy: 778, rx: 94, ry: 78, dir: 1 },
    ];

    if (expr === "happy") {
      // Detailed upturned-corner smiling eyes
      for (const e of eyes) {
        ctx.save();
        ctx.translate(e.cx, e.cy + 12);
        // Subtle warm blush right under eye
        const grad = ctx.createRadialGradient(0, 56, 8, 0, 56, 78);
        grad.addColorStop(0, "rgba(255, 138, 152, 0.36)");
        grad.addColorStop(1, "rgba(255, 138, 152, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(0, 56, 78, 34, 0, 0, Math.PI * 2);
        ctx.fill();

        // Main happy arc with upturned outer wing
        ctx.strokeStyle = "#1b1411";
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = 17;
        ctx.beginPath();
        if (e.dir < 0) {
          ctx.moveTo(-78, 8);
          ctx.bezierCurveTo(-48, -42, 34, -44, 68, 16);
        } else {
          ctx.moveTo(-68, 16);
          ctx.bezierCurveTo(-34, -44, 48, -42, 78, 8);
        }
        ctx.stroke();

        // Secondary delicate upper crease + outer upturned lash tick
        ctx.lineWidth = 7;
        ctx.strokeStyle = "#2b201b";
        ctx.beginPath();
        if (e.dir < 0) {
          ctx.moveTo(-76, -12);
          ctx.quadraticCurveTo(-50, -54, 10, -50);
          ctx.moveTo(-72, 2);
          ctx.lineTo(-92, -16);
        } else {
          ctx.moveTo(76, -12);
          ctx.quadraticCurveTo(50, -54, -10, -50);
          ctx.moveTo(72, 2);
          ctx.lineTo(92, -16);
        }
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    const openScale = clamp(1 - blinkAmt * 0.96, 0.04, 1);

    for (const e of eyes) {
      if (blinkAmt > 0.88) {
        // Pure-black closed eyelid curve
        ctx.save();
        ctx.strokeStyle = "#171210";
        ctx.lineWidth = 15;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(e.cx - e.rx * 0.84, e.cy + 16);
        ctx.quadraticCurveTo(e.cx, e.cy + 36, e.cx + e.rx * 0.84, e.cy + 14);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      // Draw sclera
      drawLayer(e.white, 0, 0, 0, 1, openScale);

      // Clip iris inside sclera ellipse
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(e.cx, e.cy, e.rx * 0.92, e.ry * 0.92 * openScale, 0, 0, Math.PI * 2);
      ctx.clip();
      const irisScale = expr === "angry" ? 0.92 : 1.0;
      drawLayer(e.iris, ix, iy * openScale, 0, irisScale, irisScale * openScale);
      ctx.restore();

      // Draw eyelashes on top
      const lashY = blinkAmt * 18;
      drawLayer(e.lash, 0, lashY, 0, 1, clamp(1 - blinkAmt * 0.55, 0.45, 1));

      // Half-lid overlay for sleepy / disgust / impatient
      if (expr === "sleepy" || expr === "disgust" || expr === "impatient") {
        const drop = expr === "sleepy" ? 0.46 : 0.34;
        ctx.save();
        ctx.fillStyle = "#fce7d6";
        ctx.beginPath();
        ctx.rect(e.cx - e.rx - 10, e.cy - e.ry - 24, (e.rx + 10) * 2, e.ry * 2 * drop + 22);
        ctx.fill();
        ctx.strokeStyle = "#191310";
        ctx.lineWidth = 12;
        ctx.lineCap = "round";
        ctx.beginPath();
        const lidY = e.cy - e.ry + e.ry * 2 * drop;
        ctx.moveTo(e.cx - e.rx * 0.88, lidY);
        ctx.lineTo(e.cx + e.rx * 0.88, lidY + (expr === "impatient" ? -e.dir * 8 : 0));
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawSideHead(sideKey, lookX, lookY, blinkAmt, expr) {
    const s = manifest[sideKey];
    const baseImg = images.get(`${sideKey}_base`);
    const irisImg = images.get(`${sideKey}_iris`);
    const lashImg = images.get(`${sideKey}_lash`);
    if (!s || !baseImg) return;

    // 1. Base head (hair, face, sclera)
    ctx.drawImage(baseImg, s.x, s.y, s.w, s.h);

    if ((expr === "happy" || blinkAmt > 0.86) && s.scleraBoxes) {
      // Cover both sclera and baked upper eyelash outline cleanly with matched skin tone
      const isRightSide = sideKey === "turnRight";
      for (let i = 0; i < s.scleraBoxes.length; i++) {
        const box = s.scleraBoxes[i];
        const rx = box.rx * 1.26;
        const ry = box.ry * 1.24;
        const cy = box.cy - 10;

        ctx.save();
        const grad = ctx.createRadialGradient(box.cx, cy, Math.min(rx, ry) * 0.55, box.cx, cy, Math.max(rx, ry) * 1.08);
        grad.addColorStop(0, "rgba(252, 231, 218, 1)");
        grad.addColorStop(0.84, "rgba(252, 231, 218, 1)");
        grad.addColorStop(1, "rgba(252, 231, 218, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(box.cx, cy, rx * 1.08, ry * 1.08, 0, 0, Math.PI * 2);
        ctx.fill();

        const halfW = box.rx * 0.84;
        const isLeftEye = i === 1;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        if (expr === "happy") {
          // Warm dark-brown smiling line with gently upturned outer corner
          ctx.strokeStyle = "#3e2a22";
          ctx.lineWidth = 12;
          ctx.beginPath();
          if (!isLeftEye) {
            ctx.moveTo(box.cx - halfW - 6, box.cy - 4);
            ctx.quadraticCurveTo(box.cx, box.cy - 28, box.cx + halfW * 0.9, box.cy + 6);
          } else {
            ctx.moveTo(box.cx - halfW * 0.9, box.cy + 6);
            ctx.quadraticCurveTo(box.cx, box.cy - 28, box.cx + halfW + 6, box.cy - 4);
          }
          ctx.stroke();

          // Soft upper eyelid crease
          ctx.strokeStyle = "rgba(125, 84, 68, 0.55)";
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(box.cx - halfW * 0.55, box.cy - 26);
          ctx.quadraticCurveTo(box.cx, box.cy - 36, box.cx + halfW * 0.55, box.cy - 26);
          ctx.stroke();
        } else {
          // Pure-black gentle closed eyelid for blink
          ctx.strokeStyle = "#181210";
          ctx.lineWidth = 12;
          ctx.beginPath();
          ctx.moveTo(box.cx - halfW, box.cy + 2);
          ctx.quadraticCurveTo(box.cx, box.cy + 20, box.cx + halfW, box.cy + 2);
          ctx.stroke();

          // Outer lash flick
          const dir = (isRightSide ? i === 1 : i === 0) ? (i === 1 ? 1 : -1) : (i === 1 ? 1 : -1);
          const outX = dir > 0 ? box.cx + halfW : box.cx - halfW;
          ctx.lineWidth = 7.5;
          ctx.beginPath();
          ctx.moveTo(outX, box.cy + 2);
          ctx.lineTo(outX + dir * 12, box.cy - 8);
          ctx.stroke();
        }
        ctx.restore();
      }
      return;
    }

    // 2. Clipped gaze-shifted iris
    if (irisImg && s.scleraBoxes) {
      const ix = clamp(lookX, -1, 1) * 20;
      const iy = clamp(lookY, -1, 1) * 14;
      ctx.save();
      ctx.beginPath();
      for (const box of s.scleraBoxes) {
        ctx.moveTo(box.cx + box.rx * 0.94, box.cy);
        ctx.ellipse(box.cx, box.cy, box.rx * 0.94, box.ry * 0.94, 0, 0, Math.PI * 2);
      }
      ctx.clip();
      ctx.drawImage(irisImg, s.x + ix, s.y + iy, s.w, s.h);
      ctx.restore();
    }

    // 3. Lashes on top
    if (lashImg) {
      ctx.drawImage(lashImg, s.x, s.y + blinkAmt * 14, s.w, s.h);
    }
  }

  function drawCookieAnimation(progress) {
    // Mouth center in 1351x1164 canvas is (595, 892) -> relative to center (675.5, 582) is (-80, +310)
    const mouthX = 595;
    const mouthY = 892;

    // Cookie enters from lower-right to mouth (0..0.2), then 4 bites (0.2..0.92), fade out
    let cx = mouthX;
    let cy = mouthY;
    let scale = 1.0;
    let alpha = 1.0;
    let biteCount = 0;

    if (progress < 0.18) {
      const p = progress / 0.18;
      const ease = 1 - Math.pow(1 - p, 3);
      cx = lerp(mouthX + 260, mouthX + 22, ease);
      cy = lerp(mouthY + 180, mouthY + 18, ease);
      scale = lerp(0.75, 1.0, ease);
    } else if (progress < 0.92) {
      const p = (progress - 0.18) / 0.74;
      biteCount = Math.min(3, Math.floor(p * 4));
      const chomp = Math.sin(p * Math.PI * 8);
      cx = mouthX + 16 + chomp * 8;
      cy = mouthY + 14 + Math.abs(chomp) * 10;
      scale = clamp(1.0 - biteCount * 0.21, 0.28, 1.0);
      // Spawn crumbs near peak of chomp
      if (chomp > 0.92 && state.crumbs.length < 18) {
        for (let i = 0; i < 2; i++) {
          state.crumbs.push({
            x: mouthX + (Math.random() - 0.5) * 44,
            y: mouthY + 12,
            vx: (Math.random() - 0.5) * 190,
            vy: -40 - Math.random() * 110,
            r: 6 + Math.random() * 7,
            life: 1.0,
          });
        }
      }
    } else {
      alpha = clamp(1 - (progress - 0.92) / 0.08, 0, 1);
      scale = 0.25;
    }

    // Draw open chewing mouth
    const jaw = Math.abs(Math.sin(progress * Math.PI * 10));
    ctx.save();
    ctx.fillStyle = "#b84e52";
    ctx.beginPath();
    ctx.ellipse(mouthX, mouthY + 4, 34, 14 + jaw * 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e87e82";
    ctx.beginPath();
    ctx.ellipse(mouthX, mouthY + 10 + jaw * 5, 22, 9 + jaw * 5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Draw crispy chocolate-chip cookie
    if (alpha > 0.02) {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(cx, cy);
      ctx.scale(scale, scale);

      ctx.fillStyle = "#d99b52";
      ctx.strokeStyle = "#8a5624";
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(0, 0, 74, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Highlight rim
      ctx.fillStyle = "#e8b672";
      ctx.beginPath();
      ctx.arc(-10, -10, 56, 0, Math.PI * 2);
      ctx.fill();

      // Chocolate chips
      const chips = [
        [-26, -22, 11],
        [22, -26, 10],
        [-30, 18, 9],
        [14, 12, 12],
        [-2, -2, 8],
        [32, 22, 9],
      ];
      ctx.fillStyle = "#4d2c19";
      for (const [hx, hy, hr] of chips) {
        ctx.beginPath();
        ctx.arc(hx, hy, hr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Draw flying crumbs
    for (const c of state.crumbs) {
      ctx.save();
      ctx.globalAlpha = clamp(c.life, 0, 1);
      ctx.fillStyle = "#c98940";
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawExpressionOverlays(expr) {
    if (expr === "angry") {
      // Anger cross mark near upper right brow
      ctx.save();
      ctx.translate(920, 390);
      ctx.strokeStyle = "#e2474b";
      ctx.lineWidth = 16;
      ctx.lineCap = "round";
      const s = 34;
      ctx.beginPath();
      ctx.moveTo(-s, -s * 0.25);
      ctx.quadraticCurveTo(-s * 0.25, -s * 0.25, -s * 0.25, -s);
      ctx.moveTo(s, -s * 0.25);
      ctx.quadraticCurveTo(s * 0.25, -s * 0.25, s * 0.25, -s);
      ctx.moveTo(-s, s * 0.25);
      ctx.quadraticCurveTo(-s * 0.25, s * 0.25, -s * 0.25, s);
      ctx.moveTo(s, s * 0.25);
      ctx.quadraticCurveTo(s * 0.25, s * 0.25, s * 0.25, s);
      ctx.stroke();
      ctx.restore();
    } else if (expr === "impatient") {
      // Sweat drop
      ctx.save();
      ctx.translate(940, 440 + Math.sin(state.t * 5) * 8);
      ctx.fillStyle = "#76c6f5";
      ctx.strokeStyle = "#3578a8";
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(0, -48);
      ctx.bezierCurveTo(34, -4, 34, 42, 0, 46);
      ctx.bezierCurveTo(-34, 42, -34, -4, 0, -48);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (expr === "happy") {
      // Floating sparkles
      const sp = Math.sin(state.t * 6) * 10;
      ctx.save();
      ctx.fillStyle = "#ffd15c";
      const pts = [
        [210, 320 + sp, 28],
        [1080, 290 - sp, 24],
      ];
      for (const [x, y, r] of pts) {
        ctx.beginPath();
        ctx.moveTo(x, y - r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.quadraticCurveTo(x, y, x, y + r);
        ctx.quadraticCurveTo(x, y, x - r, y);
        ctx.quadraticCurveTo(x, y, x, y - r);
        ctx.fill();
      }
      ctx.restore();
    } else if (expr === "sleepy") {
      // Floating Zzz
      ctx.save();
      ctx.font = "bold 74px sans-serif";
      ctx.fillStyle = "rgba(110, 148, 198, 0.85)";
      const drift = (state.t * 28) % 60;
      ctx.fillText("Z", 960 + drift * 0.3, 390 - drift);
      ctx.font = "bold 50px sans-serif";
      ctx.fillText("z", 1020 + drift * 0.4, 330 - drift);
      ctx.restore();
    }
  }

  // ---- Main Update & Render Loop ----
  let lastFrameAt = performance.now();

  function tick(now) {
    const dt = Math.min(0.05, (now - lastFrameAt) / 1000);
    lastFrameAt = now;
    state.t += dt;

    // 1. Update expression timeout / night sleepy check
    if (state.expr !== "neutral" && state.t > state.exprUntil) {
      state.expr = "neutral";
    }
    const hour = new Date().getHours();
    if (state.expr === "neutral" && (hour >= 23 || hour < 6) && !state.dragging && !state.eating && state.t - state.lastCursorMoveAt > 12) {
      state.expr = "sleepy";
      state.exprUntil = state.t + 6;
    }

    // 2. Natural idle eye saccades when cursor hasn't moved recently
    if (store.settings.idleSaccade && state.t - state.lastCursorMoveAt > 3.2) {
      if (state.t > state.nextSaccadeAt) {
        state.nextSaccadeAt = state.t + 2.4 + Math.random() * 2.8;
        if (Math.random() < 0.35) {
          state.saccadeX = 0;
          state.saccadeY = 0;
        } else {
          state.saccadeX = (Math.random() - 0.5) * 1.4;
          state.saccadeY = (Math.random() - 0.5) * 0.9;
        }
      }
      state.targetLookX = state.saccadeX;
      state.targetLookY = state.saccadeY;
    }

    state.lookX = lerp(state.lookX, state.targetLookX, Math.min(1, dt * 11));
    state.lookY = lerp(state.lookY, state.targetLookY, Math.min(1, dt * 11));

    // 3. Natural blinking
    if (store.settings.naturalBlink && state.expr !== "happy") {
      if (state.blinkPhase === 0 && state.t >= state.nextBlinkAt) {
        state.blinkPhase = 0.001;
        state.doubleBlink = Math.random() < 0.18;
      }
      if (state.blinkPhase > 0) {
        state.blinkPhase += dt * 7.8;
        if (state.blinkPhase < 1) {
          state.blinkAmt = Math.sin(state.blinkPhase * Math.PI);
        } else if (state.doubleBlink && state.blinkPhase < 2.15) {
          const p2 = clamp(state.blinkPhase - 1.15, 0, 1);
          state.blinkAmt = Math.sin(p2 * Math.PI);
        } else {
          state.blinkPhase = 0;
          state.blinkAmt = 0;
          state.nextBlinkAt = state.t + 2.4 + Math.random() * 3.6;
        }
      }
    } else {
      state.blinkAmt = 0;
    }

    // 4. Eating progress & crumbs
    let eatProgress = 0;
    if (state.eating) {
      eatProgress = (state.t - state.eatStart) / state.eatDuration;
      for (const c of state.crumbs) {
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.vy += 420 * dt;
        c.life -= dt * 1.4;
      }
      state.crumbs = state.crumbs.filter((c) => c.life > 0);
      if (eatProgress >= 1) {
        state.eating = false;
        triggerExpression("happy", 2.2);
      }
    }

    // 5. 2D Ballistic Hop Wandering
    let hopSquashX = 1;
    let hopSquashY = 1;
    let hopOffsetY = 0;
    if (state.hop) {
      const p = clamp((state.t - state.hop.startT) / state.hop.dur, 0, 1);
      if (p < 0.18) {
        // Crouch anticipation
        const cp = p / 0.18;
        hopSquashX = 1 + 0.09 * Math.sin(cp * Math.PI * 0.5);
        hopSquashY = 1 - 0.10 * Math.sin(cp * Math.PI * 0.5);
        hopOffsetY = 5 * cp;
      } else if (p < 0.84) {
        // Ballistic parabolic flight moving the real OS window
        const fp = (p - 0.18) / 0.66;
        const arc = Math.sin(fp * Math.PI) * state.hop.arcH;
        const nx = lerp(state.hop.sx, state.hop.tx, fp);
        const ny = lerp(state.hop.sy, state.hop.ty, fp) - arc;
        moveWindowPhys(nx, ny);
        hopSquashX = 0.94;
        hopSquashY = 1.07;
      } else {
        // Landing squash recovery
        const lp = (p - 0.84) / 0.16;
        moveWindowPhys(state.hop.tx, state.hop.ty);
        hopSquashX = 1 + 0.08 * Math.sin((1 - lp) * Math.PI);
        hopSquashY = 1 - 0.09 * Math.sin((1 - lp) * Math.PI);
      }
      if (p >= 1) {
        state.hop = null;
      }
    } else if (state.t >= state.nextWanderAt) {
      triggerWanderHop();
    }

    // 6. Spring physics for bow & wheat clip
    const breath = Math.sin(state.t * 2.4);
    const targetBow = breath * 0.03 + state.dragTilt * 0.45;
    const targetWheat = -breath * 0.025 + state.dragTilt * 0.35;
    state.bowVel += (targetBow - state.bowAngle) * 140 * dt;
    state.bowVel *= Math.exp(-8.5 * dt);
    state.bowAngle += state.bowVel * dt;

    state.wheatVel += (targetWheat - state.wheatAngle) * 160 * dt;
    state.wheatVel *= Math.exp(-9.0 * dt);
    state.wheatAngle += state.wheatVel * dt;

    if (!state.dragging) {
      state.dragTilt = lerp(state.dragTilt, 0, Math.min(1, dt * 10));
    }

    // 7. Dock slide interpolation
    if (state.dock) {
      const targetSlide = state.dock.stage === "head" ? 0 : 1;
      state.dockSlide = lerp(state.dockSlide, targetSlide, Math.min(1, dt * 12));
    }

    // ---- Render ----
    ctx.clearRect(0, 0, winLogicalW, winLogicalH);
    if (assetsReady && manifest) {
      const size = clamp(Number(store.settings.size) || 168, 100, 240);
      const scale = size / manifest.canvasW;
      const drawW = manifest.canvasW * scale;
      const drawH = manifest.canvasH * scale;

      if (state.dock) {
        // Edge-docked 3/4 side head rotated +/-78 deg anchored at eye midpoint (zero gap, zero clipping!)
        const isLeft = state.dock.side === 0;
        const sideKey = isLeft ? "turnRight" : "turnLeft";
        const anchorX = isLeft ? 878.5 : 509.0;
        const anchorY = isLeft ? 771.5 : 774.0;
        const rotDeg = isLeft ? 78 : -78;
        const rotRad = (rotDeg * Math.PI) / 180;

        // Horizontal slide from flush head peek (0) to half peek (1)
        const peekShift = lerp(size * 0.02, size * 0.30, state.dockSlide);
        const targetScreenX = isLeft ? peekShift : winLogicalW - peekShift;
        const targetScreenY = winLogicalH - size * 0.62 + breath * 2.2;

        ctx.save();
        ctx.translate(targetScreenX, targetScreenY);
        ctx.rotate(rotRad);
        ctx.scale(scale, scale);
        ctx.translate(-anchorX, -anchorY);

        // Rotate gaze vector into local head coordinates
        const cosR = Math.cos(-rotRad);
        const sinR = Math.sin(-rotRad);
        const localLookX = state.lookX * cosR - state.lookY * sinR;
        const localLookY = state.lookX * sinR + state.lookY * cosR;
        drawSideHead(sideKey, localLookX, localLookY, state.blinkAmt, state.expr);
        ctx.restore();

        // Hit box covers the visible peeking head flush to edge
        const visW = Math.max(size * 0.52, peekShift + size * 0.42);
        headBox = {
          x: isLeft ? 0 : winLogicalW - visW,
          y: targetScreenY - size * 0.56,
          w: visW,
          h: size * 1.12,
        };
      } else {
        // Normal floating chibi head centered horizontally, anchored near bottom of window (leaving top room for bubble)
        const centerX = winLogicalW * 0.5;
        const centerY = winLogicalH - drawH * 0.5 - 16 + breath * 2.8 + hopOffsetY;

        ctx.save();
        ctx.translate(centerX, centerY);
        ctx.rotate(state.dragTilt + breath * 0.015);
        ctx.scale(scale * hopSquashX, scale * hopSquashY);
        ctx.translate(-manifest.canvasW * 0.5, -manifest.canvasH * 0.5);

        if (state.stance === "right" && !state.eating) {
          drawSideHead("turnRight", state.lookX, state.lookY, state.blinkAmt, state.expr);
          drawExpressionOverlays(state.expr);
        } else if (state.stance === "left" && !state.eating) {
          drawSideHead("turnLeft", state.lookX, state.lookY, state.blinkAmt, state.expr);
          drawExpressionOverlays(state.expr);
        } else {
          // Full 13-layer front chibi head
          const headShiftX = state.lookX * 14;
          const headShiftY = state.lookY * 9;
          drawLayer("01_back_hair", -headShiftX * 0.35, -headShiftY * 0.25);
          drawLayer("02_face_base", headShiftX * 0.2, headShiftY * 0.2);

          if (state.eating) {
            // Mouth is replaced by animated chewing mouth + cookie
          } else {
            const mouthDy = state.expr === "happy" ? -6 : state.expr === "angry" ? 8 : 0;
            const mouthSx = state.expr === "happy" ? 1.16 : 1.0;
            drawLayer("03_mouth", headShiftX * 0.4, headShiftY * 0.35 + mouthDy, 0, mouthSx, 1);
          }

          ctx.save();
          ctx.translate(headShiftX * 0.35, headShiftY * 0.3);
          drawFrontEyes(state.lookX, state.lookY, state.blinkAmt, state.expr);
          ctx.restore();

          const browDy = state.expr === "angry" ? 18 : state.expr === "happy" ? -10 : state.expr === "impatient" ? 8 : 0;
          drawLayer("10_eyebrows", headShiftX * 0.4, headShiftY * 0.3 + browDy);
          drawLayer("11_front_hair", headShiftX * 0.5, headShiftY * 0.35);
          drawLayer("12_bow", headShiftX * 0.45, headShiftY * 0.35, state.bowAngle);
          drawLayer("13_wheat_clip", headShiftX * 0.45, headShiftY * 0.35, state.wheatAngle);

          if (state.eating) {
            drawCookieAnimation(eatProgress);
          }
          drawExpressionOverlays(state.expr);
        }
        ctx.restore();

        headBox = {
          x: centerX - drawW * 0.46,
          y: centerY - drawH * 0.46,
          w: drawW * 0.92,
          h: drawH * 0.92,
        };
      }

      // Position speech bubble snug right above the head
      if (state.bubbleOpen) {
        const bubbleBottom = Math.max(8, headBox.y - 6);
        const bh = bubbleEl.offsetHeight || 42;
        bubbleEl.style.top = `${Math.max(4, bubbleBottom - bh)}px`;
        const clampedCenter = clamp(headBox.x + headBox.w * 0.5, 96, winLogicalW - 96);
        bubbleEl.style.left = `${clampedCenter}px`;
      }

      syncHitZone(false);
    }

    requestAnimationFrame(tick);
  }

  // ---- Pointer & Interaction Handlers ----
  canvas.addEventListener("pointerdown", (e) => {
    if (state.menuOpen) {
      closeContextMenu();
      return;
    }
    if (e.button !== 0) return;

    state.dragging = true;
    state.dragMoved = false;
    state.hop = null;
    state.dragStartScreenX = e.screenX;
    state.dragStartScreenY = e.screenY;
    state.dragStartWinX = winPhysX;
    state.dragStartWinY = winPhysY;
    state.lastDragX = e.screenX;
    canvas.classList.add("dragging");
    canvas.setPointerCapture(e.pointerId);
    syncHitZone(true);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!state.dragging) return;
    const scale = workArea.scale || window.devicePixelRatio || 1;
    const dxCss = e.screenX - state.dragStartScreenX;
    const dyCss = e.screenY - state.dragStartScreenY;
    if (Math.hypot(dxCss, dyCss) > 5) {
      state.dragMoved = true;
      if (state.dock) {
        state.dock = null;
      }
    }
    if (!state.dragMoved) return;

    const velX = e.screenX - state.lastDragX;
    state.lastDragX = e.screenX;
    state.dragTilt = clamp(velX * 0.012, -0.26, 0.26);

    const nx = state.dragStartWinX + Math.round(dxCss * scale);
    const ny = state.dragStartWinY + Math.round(dyCss * scale);
    moveWindowPhys(nx, ny);
  });

  canvas.addEventListener("pointerup", (e) => {
    if (!state.dragging) return;
    state.dragging = false;
    canvas.classList.remove("dragging");
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch (_) {}

    if (state.dragMoved) {
      // Check edge snap
      const scale = workArea.scale || 1;
      const physW = Math.round(winLogicalW * scale);
      const edgeThresh = Math.round(32 * scale);
      if (store.settings.edgeSnap) {
        if (winPhysX <= workArea.left + edgeThresh) {
          dockToSide(0, "head");
        } else if (winPhysX + physW >= workArea.right - edgeThresh) {
          dockToSide(1, "head");
        }
      }
      scheduleNextWander();
    } else {
      handlePetClick();
    }
    syncHitZone(true);
  });

  canvas.addEventListener("dblclick", () => {
    clearTimeout(state.clickTimer);
    if (invoke) invoke("open_dashboard").catch(() => {});
  });

  function handlePetClick() {
    if (state.dock) {
      if (state.dock.stage === "head") {
        state.dock.stage = "half";
        showBubble(pick(VOICE_LINES.peek), 2600);
      } else {
        popOutFromDock(true);
      }
      return;
    }

    const now = state.t;
    if (now - state.lastTapAt < 1.35) {
      state.tapCount += 1;
    } else {
      state.tapCount = 1;
    }
    state.lastTapAt = now;

    // Slight bounce spring impulse
    state.bowVel += (Math.random() - 0.5) * 4.2;
    state.wheatVel += (Math.random() - 0.5) * 4.6;

    if (state.tapCount >= 7) {
      triggerExpression("angry", 3.4, pick(VOICE_LINES.angry));
      state.tapCount = 0;
    } else if (state.tapCount >= 4) {
      triggerExpression("impatient", 2.6, pick(VOICE_LINES.impatient));
    } else {
      triggerExpression("happy", 2.4, pick(VOICE_LINES.happy));
    }
  }

  // Right-click menu
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const mw = 158;
    const mh = 188;
    const x = clamp(e.clientX, 8, winLogicalW - mw - 8);
    const y = clamp(e.clientY, 8, winLogicalH - mh - 8);
    ctxMenu.style.left = `${x}px`;
    ctxMenu.style.top = `${y}px`;
    ctxMenu.classList.add("open");
    state.menuOpen = true;
    syncHitZone(true);
  });

  function closeContextMenu() {
    ctxMenu.classList.remove("open");
    state.menuOpen = false;
    syncHitZone(true);
  }

  ctxMenu.addEventListener("click", async (e) => {
    const btn = e.target.closest(".ctx-item");
    if (!btn) return;
    const act = btn.dataset.act;
    closeContextMenu();
    if (act === "dashboard" && invoke) {
      invoke("open_dashboard").catch(() => {});
    } else if (act === "eat") {
      startEating();
    } else if (act === "happy") {
      triggerExpression("happy", 2.8, pick(VOICE_LINES.happy));
    } else if (act === "dock") {
      toggleDock();
    } else if (act === "wander") {
      store.settings.wander = !store.settings.wander;
      showBubble(store.settings.wander ? "开启自由蹦跳啦！" : "好的，我乖乖待在原地～", 2400);
      if (invoke) {
        invoke("save_store", { json: JSON.stringify(store) }).catch(() => {});
      }
    }
  });

  bubbleEl.addEventListener("click", () => hideBubble());
  bubbleEl.addEventListener("dblclick", () => {
    hideBubble();
    if (invoke) invoke("open_dashboard").catch(() => {});
  });

  window.addEventListener("blur", () => {
    if (state.menuOpen) closeContextMenu();
  });

  window.addEventListener("resize", resizeCanvas);

  // ---- Tauri IPC Event Subscriptions ----
  async function initTauriEvents() {
    if (!listen || !invoke) return;

    try {
      const saved = await invoke("load_store");
      if (saved && saved !== "{}") {
        store = deepMergeStore(JSON.parse(saved));
      }
    } catch (_) {}

    await refreshWorkArea();
    await applySizeAndBounds();

    // Global 40Hz Windows cursor position for true full-screen eye tracking!
    await listen("global-cursor", (ev) => {
      const p = ev.payload;
      if (!p) return;
      winPhysX = p.win_x;
      winPhysY = p.win_y;
      if (p.scale) workArea.scale = p.scale;

      if (!store.settings.eyeTracking) {
        state.targetLookX = 0;
        state.targetLookY = 0;
        return;
      }

      const scale = p.scale || 1;
      const headCenterPhysX = p.win_x + (headBox.x + headBox.w * 0.5) * scale;
      const headCenterPhysY = p.win_y + (headBox.y + headBox.h * 0.5) * scale;
      const dx = p.x - headCenterPhysX;
      const dy = p.y - headCenterPhysY;
      const normRange = Math.max(260 * scale, 220);

      state.targetLookX = clamp(dx / normRange, -1, 1);
      state.targetLookY = clamp(dy / normRange, -1, 1);
      state.lastCursorMoveAt = state.t;

      // Gently turn stance toward distant cursor when idle & unlocked
      if (!state.dock && !state.eating && !state.hop && state.t > state.stanceHoldUntil) {
        if (Math.abs(dx) > 420 * scale) {
          state.stance = dx > 0 ? "right" : "left";
          state.stanceHoldUntil = state.t + 1.6;
        } else if (Math.abs(dx) < 160 * scale && state.stance !== "front") {
          state.stance = "front";
          state.stanceHoldUntil = state.t + 1.4;
        }
      }
    });

    await listen("store-updated", (ev) => {
      try {
        store = deepMergeStore(JSON.parse(ev.payload));
        applySizeAndBounds();
      } catch (_) {}
    });

    await listen("pet-command", (ev) => {
      const cmd = ev.payload;
      if (cmd === "toggleDock") toggleDock();
      else if (cmd === "dockLeft") dockToSide(0, "head");
      else if (cmd === "dockRight") dockToSide(1, "head");
      else if (cmd === "eat") startEating();
      else if (cmd === "happy") triggerExpression("happy", 2.8, pick(VOICE_LINES.happy));
      else if (cmd === "impatient") triggerExpression("impatient", 2.6, pick(VOICE_LINES.impatient));
      else if (cmd === "angry") triggerExpression("angry", 3.0, pick(VOICE_LINES.angry));
      else if (cmd === "sleepy") triggerExpression("sleepy", 4.0, pick(VOICE_LINES.sleepy));
    });

    await listen("pet-reply", (ev) => {
      const text = String(ev.payload || "").trim();
      if (!text) return;
      if (/饼干|好吃|投喂|零食/.test(text)) {
        startEating();
        showBubble(text, 5500);
      } else if (/生气|哼|讨厌|不理/.test(text)) {
        triggerExpression("angry", 3.2, text);
      } else if (/困|晚安|睡/.test(text)) {
        triggerExpression("sleepy", 4.0, text);
      } else {
        triggerExpression("happy", 3.0, text);
      }
    });
  }

  // ---- Boot ----
  resizeCanvas();
  loadAssets().then(async () => {
    await initTauriEvents();
    showBubble("我来电脑桌面陪你啦！双击我可以聊天或设置～", 4500);
    requestAnimationFrame(tick);
  });
})();
