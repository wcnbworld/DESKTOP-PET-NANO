(() => {
  const tauri = window.__TAURI__;
  const invoke = tauri?.core?.invoke;
  const listen = tauri?.event?.listen;

  const canvas = document.getElementById("petCanvas");
  const ctx = canvas.getContext("2d");
  const eyeMaskCanvas = document.createElement("canvas");
  const eyeMaskCtx = eyeMaskCanvas.getContext("2d");
  const bubbleEl = document.getElementById("bubble");
  const ctxMenu = document.getElementById("ctxMenu");

  const DEFAULT_STORE = {
    settings: {
      size: 168,
      opacity: 1.0,
      eyeTracking: true,
      naturalBlink: true,
      wander: true,
      wanderInterval: 10,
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

  let workArea = { left: 0, top: 0, right: 1920, bottom: 1040, width: 1920, height: 1040, scale: 1 };
  let winLogicalW = 320;
  let winLogicalH = 340;
  let winPhysX = 1520;
  let winPhysY = 660;

  // 1:1 synced with Android ChibiHeadLive2dRenderer
  const state = {
    t: 0,
    // Gaze & 2.5D head parallax
    currEyeX: 0,
    currEyeY: 0,
    rawMouseX: 0,
    rawMouseY: 0,
    currHeadX: 0,
    currHeadY: 0,
    lastCursorMoveAt: 0,
    nextSaccadeAt: 2.6,
    saccadeX: 0,
    saccadeY: 0,

    // Default idle is the 3/4 side head (turnLeft / turnRight)
    idleFacing: "left", // 'left' | 'right'
    prevFacingBeforeEat: "left",
    currRightBlend: 0,
    currLeftBlend: 1,
    nextStanceSwitchAt: 20.0,

    // Edge dock (3-stage continuous: head -> half -> pop-out)
    dock: null, // null | { side: 0|1, stage: 'head'|'half' }
    currEdgeBlend: 0,
    edgeSlide: 0,
    lastEdgeSide: 1,

    // Natural blink (1 = open, 0 = closed; matches Android blinkVal)
    blinkVal: 1,
    blinkPhase: 0, // 0 idle, 1 closing, 2 opening
    nextBlinkAt: 2.6,

    // Expression: 'neutral' | 'happy' | 'impatient' | 'angry' | 'disgust' | 'sleepy'
    expr: "neutral",
    exprStart: 0,
    exprDur: 1.6,
    exprUntil: 0,
    blushBoost: 0,

    // Cookie eating
    eating: false,
    eatStart: 0,
    eatDuration: 3.4,
    crumbs: [],

    // Springs for bow & wheat clip (matches Android spring constants)
    bowPos: 0,
    bowVel: 0,
    wheatPos: 0,
    wheatVel: 0,
    prevHeadAngleDeg: 0,

    // Drag & inertia
    dragging: false,
    dragStartScreenX: 0,
    dragStartScreenY: 0,
    dragStartWinX: 0,
    dragStartWinY: 0,
    dragVelX: 0,
    dragTiltDeg: 0,
    dragMoved: false,
    lastDragX: 0,

    // Tap combo
    tapCount: 0,
    lastTapAt: 0,

    // 2D ballistic hop wandering
    hop: null,
    nextWanderAt: 6.5,

    // Tap cycle & cooldown (1:1 Android v0.2.286)
    recentTapTimes: [],
    tapCycleIndex: 0,
    impatientCooldownUntil: 0,

    // Bubble & menu
    bubbleOpen: false,
    bubbleTimer: null,
    menuOpen: false,
  };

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
    disgust: [
      "切……你这是什么眼神呀～",
      "无语住了，先让我冷静一下。",
    ],
    wink: [
      "嘿嘿，这是只给你的小秘密～",
      "眨一下眼，好运就会来哦！",
    ],
    nod: [
      "嗯嗯，我都记下啦！",
      "没问题，交给我吧～",
    ],
    shake: [
      "才不是那样呢！",
      "不行不行，这个可不能答应哦。",
    ],
    surprised: [
      "哇！吓我一跳！",
      "真的吗？这也太让人意外啦！",
    ],
    shy: [
      "唔……别一直盯着我看嘛……",
      "突然夸我，会不好意思的啦……",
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
    state.bubbleTimer = setTimeout(() => hideBubble(), ms);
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
      if (s.closedFile) {
        toLoad.push({ key: `${sideKey}_closed`, src: `assets/chibi-head-live2d/${s.closedFile}` });
      }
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

  function triggerExpression(expr, duration = 1.65, line = null) {
    if (!store.settings.expressions && expr !== "neutral") {
      if (line) showBubble(line);
      return;
    }
    state.expr = expr;
    state.exprStart = state.t;
    state.exprDur = Math.max(0.4, duration);
    state.exprUntil = state.t + state.exprDur;
    // Keep current 3/4 left/right idle look during tap expressions
    if (line) showBubble(line);
  }

  function startEating() {
    if (state.dock) popOutFromDock(false);
    state.eating = true;
    state.eatStart = state.t;
    state.crumbs = [];
    state.prevFacingBeforeEat = state.idleFacing === "right" ? "right" : "left";
    state.hop = null;
    showBubble(pick(VOICE_LINES.eat), 3800);
  }

  function dockToSide(side, stage = "head", silent = false) {
    state.hop = null;
    state.eating = false;
    state.dock = { side, stage };
    state.lastEdgeSide = side;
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
    state.idleFacing = side === 0 ? "right" : "left";
    const scale = workArea.scale || 1;
    const hopDist = Math.round(88 * scale);
    const tx = side === 0 ? winPhysX + hopDist : winPhysX - hopDist;
    startHopTo(tx, winPhysY, 0.48, 34 * scale);
    triggerExpression("happy", 1.5, speak ? pick(VOICE_LINES.popout) : null);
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
    state.hop = { startT: state.t, dur, sx: winPhysX, sy: winPhysY, tx: clampedX, ty: clampedY, arcH };
    if (Math.abs(dx) > 12 * scale) {
      state.idleFacing = dx > 0 ? "right" : "left";
    }
  }

  function scheduleNextWander() {
    const base = clamp(Number(store.settings.wanderInterval) || 10, 4, 60);
    state.nextWanderAt = state.t + base * (0.75 + Math.random() * 0.5);
  }

  function triggerWanderHop() {
    if (!store.settings.wander || state.dragging || state.dock || state.eating || state.menuOpen) {
      scheduleNextWander();
      return;
    }
    const scale = workArea.scale || 1;
    const mode = Math.random();
    let dx = 0, dy = 0;
    if (mode < 0.45) {
      const mag = (40 + Math.random() * 45) * scale;
      dx = (Math.random() < 0.5 ? -1 : 1) * mag;
      dy = (Math.random() - 0.5) * 26 * scale;
    } else if (mode < 0.80) {
      const magX = (32 + Math.random() * 48) * scale;
      const magY = (50 + Math.random() * 50) * scale;
      dx = (Math.random() < 0.5 ? -1 : 1) * magX;
      dy = (Math.random() < 0.5 ? -1 : 1) * magY;
    } else {
      state.idleFacing = state.idleFacing === "left" ? "right" : "left";
      scheduleNextWander();
      return;
    }
    const physW = Math.round(winLogicalW * scale);
    const physH = Math.round(winLogicalH * scale);
    if (winPhysX + dx < workArea.left + 20 * scale || winPhysX + dx > workArea.right - physW - 20 * scale) dx = -dx;
    if (winPhysY + dy < workArea.top + 28 * scale || winPhysY + dy > workArea.bottom - physH - 16 * scale) dy = -dy;
    startHopTo(winPhysX + dx, winPhysY + dy, 0.58 + Math.random() * 0.14, (28 + Math.random() * 24) * scale);
    scheduleNextWander();
  }

  // ---- Android 1:1 Eye & Eyebrow Drawing Primitives ----
  function drawBlackClosedEye(cx, cy, halfW, isLeftEye, alpha) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // Main pure-black curved lash line
    ctx.strokeStyle = `rgba(24, 18, 16, ${alpha})`;
    ctx.lineWidth = 11.5;
    ctx.beginPath();
    ctx.moveTo(cx - halfW, cy - 2);
    ctx.quadraticCurveTo(cx, cy + 16, cx + halfW, cy - 2);
    ctx.stroke();

    // Outer eyelash flick
    ctx.lineWidth = 7.5;
    const outX = isLeftEye ? cx + halfW : cx - halfW;
    const dir = isLeftEye ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(outX, cy - 2);
    ctx.lineTo(outX + dir * 13, cy - 11);
    ctx.stroke();

    // Soft upper eyelid crease
    ctx.strokeStyle = `rgba(110, 74, 62, ${alpha * 0.45})`;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx - halfW * 0.62, cy - 24);
    ctx.quadraticCurveTo(cx, cy - 34, cx + halfW * 0.62, cy - 24);
    ctx.stroke();
    ctx.restore();
  }

  function drawHappyFlatEye(cx, cy, halfW, isLeftEye, alpha) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // Main warm dark-brown smiling line with gently upturned outer corner (exact Android style)
    ctx.strokeStyle = `rgba(62, 42, 34, ${alpha})`;
    ctx.lineWidth = 11;
    ctx.beginPath();
    if (!isLeftEye) {
      ctx.moveTo(cx - halfW - 6, cy - 10);
      ctx.quadraticCurveTo(cx - halfW * 0.45, cy + 4, cx + halfW * 0.85, cy + 2);
    } else {
      ctx.moveTo(cx - halfW * 0.85, cy + 2);
      ctx.quadraticCurveTo(cx + halfW * 0.45, cy + 4, cx + halfW + 6, cy - 10);
    }
    ctx.stroke();

    // Secondary delicate lash flick
    ctx.lineWidth = 6;
    const outX = isLeftEye ? cx + halfW + 2 : cx - halfW - 2;
    const dir = isLeftEye ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(outX, cy - 8);
    ctx.lineTo(outX + dir * 12, cy - 19);
    ctx.stroke();

    // Upper eyelid crease
    ctx.strokeStyle = `rgba(125, 84, 68, ${alpha * 0.53})`;
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    ctx.moveTo(cx - halfW * 0.58, cy - 22);
    ctx.quadraticCurveTo(cx, cy - 32, cx + halfW * 0.58, cy - 22);
    ctx.stroke();
    ctx.restore();
  }

  function drawHalfClosedEyelid(lidY, tilt, isLeftEye, alpha) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const xStart = isLeftEye ? 694 : 334;
    const xEnd = isLeftEye ? 890 : 514;
    const yStart = isLeftEye ? lidY + tilt : lidY - tilt;
    const yEnd = isLeftEye ? lidY - tilt : lidY + tilt;

    // Main dark-brown upper lash line
    ctx.strokeStyle = `rgba(50, 32, 26, ${alpha})`;
    ctx.lineWidth = 12.5;
    ctx.beginPath();
    ctx.moveTo(xStart, yStart);
    ctx.lineTo(xEnd, yEnd);
    ctx.stroke();

    // Outer eyelash flick
    ctx.lineWidth = 7.5;
    ctx.beginPath();
    if (!isLeftEye) {
      ctx.moveTo(xStart, yStart);
      ctx.lineTo(xStart - 16, yStart - 10);
    } else {
      ctx.moveTo(xEnd, yEnd);
      ctx.lineTo(xEnd + 16, yEnd - 10);
    }
    ctx.stroke();

    // Soft upper eyelid crease above the lowered lid
    ctx.strokeStyle = `rgba(125, 86, 72, ${alpha * 0.49})`;
    ctx.lineWidth = 3.8;
    const cStart = isLeftEye ? 724 : 368;
    const cEnd = isLeftEye ? 848 : 484;
    ctx.beginPath();
    ctx.moveTo(cStart, lidY - 23);
    ctx.lineTo(cEnd, lidY - 23);
    ctx.stroke();
    ctx.restore();
  }

  function drawCustomEyebrows(mode, alpha) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = `rgba(84, 58, 46, ${alpha * 0.94})`;
    ctx.lineWidth = 9;
    ctx.beginPath();
    if (mode === 1) {
      // Impatient furrow
      ctx.moveTo(375, 648);
      ctx.lineTo(505, 668);
      ctx.moveTo(840, 648);
      ctx.lineTo(710, 668);
    } else if (mode === 2) {
      // Angry V-brows
      ctx.moveTo(368, 636);
      ctx.lineTo(512, 684);
      ctx.moveTo(846, 636);
      ctx.lineTo(702, 684);
    } else if (mode === 3) {
      // Disgust asymmetric brows
      ctx.moveTo(372, 660);
      ctx.lineTo(504, 654);
      ctx.moveTo(710, 656);
      ctx.lineTo(842, 640);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Exact Android computeEdgeOrigin
  function computeEdgeOrigin(side, depthModelPx, angDeg, fitScale, viewW, viewH) {
    const faceCx = side === 0 ? 878.5 : 509.0;
    const faceCy = side === 0 ? 771.5 : 774.0;
    const exEye = faceCx - manifest.canvasW * 0.5;
    const eyEye = faceCy - manifest.canvasH * 0.62;
    const rad = (angDeg * Math.PI) / 180;
    const cA = Math.cos(rad);
    const sA = Math.sin(rad);
    const rotX = exEye * cA - eyEye * sA;
    const rotY = exEye * sA + eyEye * cA + manifest.canvasH * 0.12;
    const targetEyeX = side === 0 ? depthModelPx * fitScale : viewW - depthModelPx * fitScale;
    const targetEyeY = viewH * 0.62;
    return [targetEyeX - rotX * fitScale, targetEyeY - rotY * fitScale];
  }

  // Exact Android drawFrontHead (13 layers + 2.5D parallax + eye perspective + pure-black blink + happy flat eyes)
  function drawOpenMouth(cx, cy, open, alpha) {
    const rx = 18 + open * 15;
    const ry = 8 + open * 22;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = "rgb(188, 92, 92)";
    ctx.beginPath();
    ctx.ellipse(cx, cy + ry * 0.275, rx, ry * 0.725, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgb(242, 148, 148)";
    ctx.beginPath();
    ctx.ellipse(cx, cy + ry * 0.52, rx * 0.65, ry * 0.40, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgb(108, 66, 56)";
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.ellipse(cx, cy + ry * 0.275, rx, ry * 0.725, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawFrontHead(alpha, ox, oy, fitScale, totalAngleDeg, breath, squashX, squashY, openR, openL, isClosedR, isClosedL, isHappy, browMode, mouthOpen = 0, lidTilt = 0, browY = 0) {
    const gazeShiftX = state.currEyeX * 24;
    const gazeShiftY = state.currEyeY * 16;
    const px = state.currHeadX * 32;
    const py = state.currHeadY * 18;
    const eyePerspR = 1 + state.currHeadX * 0.04;
    const eyePerspL = 1 - state.currHeadX * 0.10;
    const rad = (totalAngleDeg * Math.PI) / 180;

    const halfR = !isClosedR && openR < 0.96;
    const halfL = !isClosedL && openL < 0.96;
    const lidYR = 696 + (1 - openR) * 132;
    const lidYL = 696 + (1 - openL) * 136;
    const tiltR = lidTilt * Math.min(1, (1 - openR) * 2.5);
    const tiltL = lidTilt * Math.min(1, (1 - openL) * 2.5);

    for (const l of manifest.layers) {
      const img = images.get(l.id);
      if (!img) continue;
      const id = l.id;

      // Hide white sclera & blue iris completely when closed -> pure-black blinking & clean happy eyes!
      if ((id === "04_eye_white_R" || id === "05_eye_iris_R") && isClosedR) continue;
      if ((id === "07_eye_white_L" || id === "08_eye_iris_L") && isClosedL) continue;
      if (id === "10_eyebrows" && browMode !== 0) continue;

      if (id === "03_mouth" && (state.eating || mouthOpen > 0.08)) {
        if (!state.eating && mouthOpen > 0.08) {
          ctx.save(); ctx.globalAlpha = alpha; ctx.translate(ox, oy); ctx.scale(fitScale * squashX, fitScale * squashY); ctx.translate(0, manifest.canvasH * 0.12); ctx.rotate(rad); ctx.translate(-manifest.canvasW * 0.5, -manifest.canvasH * 0.62 + breath * 4); ctx.translate(px * 0.45, py * 0.40); drawOpenMouth(595, 892, mouthOpen, alpha); ctx.restore();
        }
        continue;
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(ox, oy);
      ctx.scale(fitScale * squashX, fitScale * squashY);
      ctx.translate(0, manifest.canvasH * 0.12);
      ctx.rotate(rad);
      ctx.translate(-manifest.canvasW * 0.5, -manifest.canvasH * 0.62 + breath * 4);

      // 2.5D depth parallax matching Android ChibiHeadLive2dRenderer
      if (id === "01_back_hair") {
        ctx.translate(-px * 0.65, -py * 0.45);
      } else if (id === "02_face_base") {
        ctx.translate(px * 0.15, py * 0.15);
      } else if (id === "03_mouth") {
        ctx.translate(px * 0.45, py * 0.40);
      } else if (id.startsWith("04_") || id.startsWith("05_") || id.startsWith("06_") || id.startsWith("07_") || id.startsWith("08_") || id.startsWith("09_")) {
        ctx.translate(px * 0.48, py * 0.42);
      } else if (id === "10_eyebrows") {
        ctx.translate(px * 0.52, py * 0.48 + browY);
      } else if (id === "11_front_hair") {
        ctx.translate(px * 0.30, py * 0.25);
      } else if (id === "12_bow") {
        ctx.translate(px * 0.35, py * 0.22);
        ctx.translate(l.pivotX, l.pivotY);
        ctx.rotate((state.bowPos * 0.42 * Math.PI) / 180);
        ctx.translate(-l.pivotX, -l.pivotY);
      } else if (id === "13_wheat_clip") {
        ctx.translate(px * 0.35, py * 0.22);
        ctx.translate(l.pivotX, l.pivotY);
        ctx.rotate((state.wheatPos * 0.40 * Math.PI) / 180);
        ctx.translate(-l.pivotX, -l.pivotY);
      }

      // Half-closed upper eyelid clipping (reveals exact shaded skin of 02_face_base above eyelid!)
      if (halfR && (id === "04_eye_white_R" || id === "05_eye_iris_R" || id === "06_eyelash_R")) {
        ctx.beginPath();
        ctx.moveTo(280, lidYR - tiltR);
        ctx.lineTo(560, lidYR + tiltR);
        ctx.lineTo(560, 920);
        ctx.lineTo(280, 920);
        ctx.closePath();
        ctx.clip();
      } else if (halfL && (id === "07_eye_white_L" || id === "08_eye_iris_L" || id === "09_eyelash_L")) {
        ctx.beginPath();
        ctx.moveTo(650, lidYL + tiltL);
        ctx.lineTo(940, lidYL - tiltL);
        ctx.lineTo(940, 920);
        ctx.lineTo(650, 920);
        ctx.closePath();
        ctx.clip();
      }

      if (id === "05_eye_iris_R" || id === "08_eye_iris_L") {
        const isR = id === "05_eye_iris_R";
        const whiteId = isR ? "04_eye_white_R" : "07_eye_white_L";
        const whiteLayer = manifest.layers.find((wl) => wl.id === whiteId);
        const whiteImg = images.get(whiteId);
        const cx = isR ? 440 : 774;
        const cy = isR ? 775 : 778;
        const persp = isR ? eyePerspR : eyePerspL;
        const gy = clamp(gazeShiftY, -11, 15);
        const gx = clamp(gazeShiftX, -22, 22);

        if (whiteLayer && whiteImg) {
          const mw = whiteLayer.w;
          const mh = whiteLayer.h;
          if (eyeMaskCanvas.width !== mw || eyeMaskCanvas.height !== mh) {
            eyeMaskCanvas.width = mw;
            eyeMaskCanvas.height = mh;
          }
          eyeMaskCtx.clearRect(0, 0, mw, mh);
          eyeMaskCtx.globalCompositeOperation = "source-over";
          eyeMaskCtx.drawImage(whiteImg, 0, 0, mw, mh);
          eyeMaskCtx.globalCompositeOperation = "source-in";
          eyeMaskCtx.save();
          eyeMaskCtx.translate(cx - whiteLayer.x, cy - whiteLayer.y);
          eyeMaskCtx.scale(persp, 1);
          eyeMaskCtx.translate(-(cx - whiteLayer.x) + gx, -(cy - whiteLayer.y) + gy);
          eyeMaskCtx.drawImage(img, l.x - whiteLayer.x, l.y - whiteLayer.y, l.w, l.h);
          eyeMaskCtx.restore();
          eyeMaskCtx.globalCompositeOperation = "source-over";
          ctx.drawImage(eyeMaskCanvas, whiteLayer.x, whiteLayer.y, mw, mh);
          ctx.restore();
          continue;
        }
        ctx.translate(cx, cy);
        ctx.scale(persp, 1);
        ctx.translate(-cx + gx, -cy + gy);
      } else if (id === "06_eyelash_R" && isClosedR) {
        if (isHappy) drawHappyFlatEye(440, 782, 68, false, alpha);
        else drawBlackClosedEye(440, 784, 68, false, alpha);
        ctx.restore();
        continue;
      } else if (id === "09_eyelash_L" && isClosedL) {
        if (isHappy) drawHappyFlatEye(774, 785, 68, true, alpha);
        else drawBlackClosedEye(774, 787, 68, true, alpha);
        ctx.restore();
        continue;
      }

      ctx.drawImage(img, l.x, l.y, l.w, l.h);

      // Draw crisp half-closed upper eyelid lash line outside clip
      if (id === "06_eyelash_R" && halfR) {
        ctx.restore();
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(ox, oy);
        ctx.scale(fitScale * squashX, fitScale * squashY);
        ctx.translate(0, manifest.canvasH * 0.12);
        ctx.rotate(rad);
        ctx.translate(-manifest.canvasW * 0.5 + px * 0.48, -manifest.canvasH * 0.62 + breath * 4 + py * 0.42);
        drawHalfClosedEyelid(lidYR, tiltR, false, alpha);
      } else if (id === "09_eyelash_L" && halfL) {
        ctx.restore();
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(ox, oy);
        ctx.scale(fitScale * squashX, fitScale * squashY);
        ctx.translate(0, manifest.canvasH * 0.12);
        ctx.rotate(rad);
        ctx.translate(-manifest.canvasW * 0.5 + px * 0.48, -manifest.canvasH * 0.62 + breath * 4 + py * 0.42);
        drawHalfClosedEyelid(lidYL, tiltL, true, alpha);
      }

      // Soft dual-layer blush boost on face_base (1:1 Android v0.2.286)
      if (id === "02_face_base" && state.blushBoost > 0.02 && store.settings.expressions) {
        const aOuter = Math.min(0.28, state.blushBoost * 0.22) * alpha;
        const aInner = Math.min(0.35, state.blushBoost * 0.27) * alpha;
        ctx.fillStyle = `rgba(255, 138, 142, ${aOuter})`;
        ctx.beginPath(); ctx.ellipse(372, 863, 84, 45, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(838, 863, 84, 45, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = `rgba(255, 118, 126, ${aInner})`;
        ctx.beginPath(); ctx.ellipse(373, 863.5, 55, 28.5, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(837, 863.5, 55, 28.5, 0, 0, Math.PI * 2); ctx.fill();
      }

      // Draw custom expressive eyebrows cleanly over bangs (anime peek-through style)
      if (id === "11_front_hair" && browMode !== 0) {
        ctx.translate(px * 0.22, py * 0.23 + browY);
        drawCustomEyebrows(browMode, alpha * 0.92);
      }

      ctx.restore();
    }
  }

  // Exact Android drawSideHead (3-layer gaze stack + subtle head follow + matched skin cover when closed)
  function drawSideHead(alpha, sideKey, isRightSide, ox, oy, fitScale, totalAngleDeg, breath, squashX, squashY, isClosed, isHappy, sideFollow) {
    const s = manifest[sideKey];
    const baseImg = images.get(`${sideKey}_base`);
    const closedImg = images.get(`${sideKey}_closed`);
    const irisImg = images.get(`${sideKey}_iris`);
    const lashImg = images.get(`${sideKey}_lash`);
    if (!s || !baseImg) return;

    const followX = sideFollow ? state.currEyeX * 15 * fitScale : 0;
    const followY = sideFollow ? state.currEyeY * 10 * fitScale : 0;
    const followTilt = sideFollow ? state.currEyeX * 2.4 : 0;
    const rad = ((totalAngleDeg + followTilt) * Math.PI) / 180;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(ox + followX, oy + followY);
    ctx.scale(fitScale * squashX, fitScale * squashY);
    ctx.translate(0, manifest.canvasH * 0.12);
    ctx.rotate(rad);
    ctx.translate(-manifest.canvasW * 0.5, -manifest.canvasH * 0.62 + breath * 4);

    if (isClosed && s.eyes && s.eyes.length >= 2) {
      // Draw pre-cleaned seamless closed-eye base (zero oval patch, zero leftover lashes!)
      ctx.drawImage(closedImg || baseImg, s.x, s.y, s.w, s.h);
      const e0 = s.eyes[0];
      const e1 = s.eyes[1];
      if (isHappy) {
        if (isRightSide) {
          drawHappyFlatEye(e0.x - 8, e0.y + 4, 60, false, alpha);
          drawHappyFlatEye(e1.x - 4, e1.y + 4, 40, true, alpha);
        } else {
          drawHappyFlatEye(e0.x + 4, e0.y + 4, 40, false, alpha);
          drawHappyFlatEye(e1.x + 6, e1.y + 4, 60, true, alpha);
        }
      } else {
        if (isRightSide) {
          drawBlackClosedEye(e0.x - 8, e0.y + 4, 62, false, alpha);
          drawBlackClosedEye(e1.x - 4, e1.y + 4, 42, true, alpha);
        } else {
          drawBlackClosedEye(e0.x + 4, e0.y + 4, 42, false, alpha);
          drawBlackClosedEye(e1.x + 6, e1.y + 4, 62, true, alpha);
        }
      }
    } else {
      // 1. Base head
      ctx.drawImage(baseImg, s.x, s.y, s.w, s.h);
      // 2. Clipped shifting irises
      const sideGazeX = clamp(state.currEyeX * 18, -18, 18);
      const sideGazeY = clamp(state.currEyeY * 12, -9, 13);
      if (irisImg && s.scleraBoxes) {
        ctx.save();
        ctx.beginPath();
        for (const sb of s.scleraBoxes) {
          const rx = sb.rx * 0.96;
          const ry = sb.ry * 0.92;
          const cy = sb.cy + 4;
          ctx.moveTo(sb.cx + rx, cy);
          ctx.ellipse(sb.cx, cy, rx, ry, 0, 0, Math.PI * 2);
        }
        ctx.clip();
        ctx.drawImage(irisImg, s.x + sideGazeX, s.y + sideGazeY, s.w, s.h);
        ctx.restore();
      }
      // 3. Clean eyelashes/bangs on top
      if (lashImg) {
        ctx.drawImage(lashImg, s.x, s.y, s.w, s.h);
      }
    }

    ctx.restore();
  }

  function drawCookieAnimation(ox, oy, fitScale, totalAngleDeg, breath, progress) {
    const rad = (totalAngleDeg * Math.PI) / 180;
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(fitScale, fitScale);
    ctx.translate(0, manifest.canvasH * 0.12);
    ctx.rotate(rad);
    ctx.translate(-manifest.canvasW * 0.5, -manifest.canvasH * 0.62 + breath * 4);

    // Exact mouth center (595, 892) in 1351x1164 canvas
    const mouthX = 595;
    const mouthY = 892;
    let cx = mouthX, cy = mouthY, scale = 1.0, alpha = 1.0;

    if (progress < 0.18) {
      const p = progress / 0.18;
      const ease = 1 - Math.pow(1 - p, 3);
      cx = lerp(mouthX + 240, mouthX + 20, ease);
      cy = lerp(mouthY + 170, mouthY + 16, ease);
      scale = lerp(0.75, 1.0, ease);
    } else if (progress < 0.92) {
      const p = (progress - 0.18) / 0.74;
      const biteCount = Math.min(3, Math.floor(p * 4));
      const chomp = Math.sin(p * Math.PI * 8);
      cx = mouthX + 14 + chomp * 8;
      cy = mouthY + 12 + Math.abs(chomp) * 9;
      scale = clamp(1.0 - biteCount * 0.21, 0.28, 1.0);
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

    const jaw = Math.abs(Math.sin(progress * Math.PI * 10));
    ctx.fillStyle = "#b84e52";
    ctx.beginPath();
    ctx.ellipse(mouthX, mouthY + 4, 34, 14 + jaw * 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e87e82";
    ctx.beginPath();
    ctx.ellipse(mouthX, mouthY + 10 + jaw * 5, 22, 9 + jaw * 5, 0, 0, Math.PI * 2);
    ctx.fill();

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
      ctx.fillStyle = "#e8b672";
      ctx.beginPath();
      ctx.arc(-10, -10, 56, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#4d2c19";
      for (const [hx, hy, hr] of [[-26, -22, 11], [22, -26, 10], [-30, 18, 9], [14, 12, 12], [-2, -2, 8], [32, 22, 9]]) {
        ctx.beginPath();
        ctx.arc(hx, hy, hr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    for (const c of state.crumbs) {
      ctx.save();
      ctx.globalAlpha = clamp(c.life, 0, 1);
      ctx.fillStyle = "#c98940";
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function drawExpressionOverlays(ox, oy, fitScale, totalAngleDeg, breath, expr) {
    if (!store.settings.expressions) return;
    const rad = (totalAngleDeg * Math.PI) / 180;
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(fitScale, fitScale);
    ctx.translate(0, manifest.canvasH * 0.12);
    ctx.rotate(rad);
    ctx.translate(-manifest.canvasW * 0.5, -manifest.canvasH * 0.62 + breath * 4);

    if (expr === "angry") {
      ctx.translate(920, 390);
      ctx.strokeStyle = "#e2474b";
      ctx.lineWidth = 16;
      ctx.lineCap = "round";
      const s = 34;
      ctx.beginPath();
      ctx.moveTo(-s, -s * 0.25); ctx.quadraticCurveTo(-s * 0.25, -s * 0.25, -s * 0.25, -s);
      ctx.moveTo(s, -s * 0.25); ctx.quadraticCurveTo(s * 0.25, -s * 0.25, s * 0.25, -s);
      ctx.moveTo(-s, s * 0.25); ctx.quadraticCurveTo(-s * 0.25, s * 0.25, -s * 0.25, s);
      ctx.moveTo(s, s * 0.25); ctx.quadraticCurveTo(s * 0.25, s * 0.25, s * 0.25, s);
      ctx.stroke();
    } else if (expr === "impatient" || expr === "disgust") {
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
    } else if (expr === "happy" || expr === "shy" || expr === "wink" || expr === "surprised") {
      const sp = Math.sin(state.t * 6) * 12;
      ctx.fillStyle = "#ffd15c";
      for (const [x, y, r] of [[210, 320 + sp, 28], [1080, 290 - sp, 24]]) {
        ctx.beginPath();
        ctx.moveTo(x, y - r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.quadraticCurveTo(x, y, x, y + r);
        ctx.quadraticCurveTo(x, y, x - r, y);
        ctx.quadraticCurveTo(x, y, x, y - r);
        ctx.fill();
      }
      // Cute floating pink heart
      const hx = 1015, hy = 370 - Math.abs(sp) * 1.4, hs = 26;
      ctx.fillStyle = "#ff7c98";
      ctx.beginPath();
      ctx.moveTo(hx, hy + hs * 0.7);
      ctx.bezierCurveTo(hx - hs * 1.2, hy - hs * 0.2, hx - hs * 0.6, hy - hs * 1.15, hx, hy - hs * 0.35);
      ctx.bezierCurveTo(hx + hs * 0.6, hy - hs * 1.15, hx + hs * 1.2, hy - hs * 0.2, hx, hy + hs * 0.7);
      ctx.fill();
    } else if (expr === "sleepy") {
      ctx.font = "bold 74px sans-serif";
      ctx.fillStyle = "rgba(110, 148, 198, 0.85)";
      const drift = (state.t * 28) % 60;
      ctx.fillText("Z", 960 + drift * 0.3, 390 - drift);
      ctx.font = "bold 50px sans-serif";
      ctx.fillText("z", 1020 + drift * 0.4, 330 - drift);
    }
    ctx.restore();
  }

  // ---- Main 60fps Update & Render Loop ----
  let lastFrameAt = performance.now();

  function tick(now) {
    const dt = Math.min(0.05, (now - lastFrameAt) / 1000);
    lastFrameAt = now;
    state.t += dt;

    // 1. Expression & sleepy state
    if (state.expr !== "neutral" && state.t > state.exprUntil) {
      state.expr = "neutral";
    }
    const hour = new Date().getHours();
    if (state.expr === "neutral" && (hour >= 23 || hour < 6) && !state.dragging && !state.eating && state.t - state.lastCursorMoveAt > 14) {
      state.expr = "sleepy";
      state.exprUntil = state.t + 6;
    }
    const sleepy = state.expr === "sleepy";
    let exprP = 0, exprEnv = 0;
    let exprOffsetX = 0, exprOffsetY = 0, exprAngleZ = 0, exprSquashX = 0, exprSquashY = 0;
    let exprHeadX = 0, exprHeadY = 0;
    let exprEyeShiftX = 0, exprEyeShiftY = 0, exprMouthOpen = 0, exprBrowY = 0;
    let exprEyeOpenR = 1, exprEyeOpenL = 1, exprLidTilt = 0;
    let isHappyEyes = false;
    const faceFrontForExpr = state.eating || state.expr !== "neutral";
    if (state.expr !== "neutral") {
      exprP = clamp((state.t - state.exprStart) / Math.max(0.1, state.exprDur), 0, 1);
      exprEnv = Math.sin(exprP * Math.PI);
      const hold = Math.min(1, exprEnv * 1.45);
      if (state.expr === "happy") {
        isHappyEyes = exprEnv > 0.18;
        exprAngleZ = Math.sin(exprP * Math.PI * 3) * 6.5 * exprEnv;
        exprOffsetY = -Math.abs(Math.sin(exprP * Math.PI * 2)) * 28;
        exprSquashX = 0.04 * exprEnv;
        exprSquashY = -0.03 * exprEnv;
      } else if (state.expr === "impatient") {
        exprEyeOpenR = 1 - 0.54 * hold;
        exprEyeOpenL = 1 - 0.54 * hold;
        exprLidTilt = 0;
        exprAngleZ = Math.sin(exprP * Math.PI * 6) * 5.5 * exprEnv;
        exprEyeShiftX = Math.sin(exprP * Math.PI * 2) * 0.82;
        exprEyeShiftY = -0.22 * exprEnv;
        exprMouthOpen = 0.16 * exprEnv;
        exprOffsetY = -Math.abs(Math.sin(exprP * Math.PI * 4)) * 14;
      } else if (state.expr === "angry") {
        exprEyeOpenR = 1 - 0.34 * hold;
        exprEyeOpenL = 1 - 0.34 * hold;
        exprLidTilt = 12 * hold;
        exprAngleZ = Math.sin(exprP * Math.PI * 10) * 7.5 * exprEnv;
        exprOffsetX = Math.sin(exprP * Math.PI * 12) * 14 * exprEnv;
        exprSquashX = 0.05 * exprEnv;
        exprSquashY = -0.04 * exprEnv;
        exprMouthOpen = 0.42 * exprEnv;
      } else if (state.expr === "disgust") {
        exprEyeOpenR = 1 - 0.58 * hold;
        exprEyeOpenL = 1 - 0.58 * hold;
        exprLidTilt = -5 * hold;
        exprEyeShiftX = -0.78 * exprEnv;
        exprEyeShiftY = -0.22 * exprEnv;
        exprAngleZ = 8.5 * exprEnv;
        exprOffsetX = 18 * exprEnv;
      } else if (state.expr === "wink") {
        exprEyeOpenR = exprP > 0.12 && exprP < 0.84 ? 0 : 1;
        exprEyeOpenL = 1 - 0.18 * exprEnv;
        exprAngleZ = 8.5 * exprEnv;
        exprHeadX = 0.38 * exprEnv;
        exprBrowY = -10 * exprEnv;
        exprMouthOpen = 0.32 * exprEnv;
      } else if (state.expr === "nod") {
        const down = Math.max(0, Math.sin(exprP * Math.PI * 4));
        exprHeadY = down * 0.95;
        exprOffsetY = down * 36;
        exprSquashY = -down * 0.035;
        exprSquashX = down * 0.025;
        exprMouthOpen = 0.18 * exprEnv;
      } else if (state.expr === "shake") {
        const sWave = Math.sin(exprP * Math.PI * 5) * exprEnv;
        exprHeadX = sWave * 1.15;
        exprAngleZ = -sWave * 6.5;
        exprEyeShiftX = -sWave * 0.45;
        exprBrowY = 4 * exprEnv;
      } else if (state.expr === "surprised") {
        const hop = Math.sin(Math.min(1, exprP * 2.4) * Math.PI);
        exprOffsetY = -hop * 55;
        exprSquashY = hop * 0.075 - (1 - hop) * 0.02 * exprEnv;
        exprSquashX = -hop * 0.05 + (1 - hop) * 0.02 * exprEnv;
        exprBrowY = -22 * exprEnv;
        exprMouthOpen = 0.90 * exprEnv;
      } else if (state.expr === "shy") {
        const shyHold = Math.min(1, exprEnv * 1.35);
        exprEyeOpenR = 1 - 0.38 * shyHold;
        exprEyeOpenL = 1 - 0.38 * shyHold;
        exprLidTilt = -4 * shyHold;
        exprAngleZ = -8.5 * exprEnv + Math.sin(exprP * Math.PI * 3.5) * 1.8 * exprEnv;
        exprHeadY = 0.45 * exprEnv;
        exprHeadX = -0.35 * exprEnv;
        exprEyeShiftX = Math.sin(exprP * Math.PI * 2.6) * 0.65 * exprEnv;
        exprEyeShiftY = 0.22 * exprEnv;
        exprBrowY = 7 * exprEnv;
      } else if (state.expr === "sleepy") {
        if (exprP < 0.78) {
          const dp = exprP / 0.78;
          const droop = Math.sin(dp * Math.PI * 0.5);
          exprEyeOpenR = 1 - droop;
          exprEyeOpenL = 1 - droop;
          exprLidTilt = -7 * droop;
          exprHeadY = droop * 0.85;
          exprOffsetY = droop * 28;
          exprBrowY = droop * 9;
        } else {
          const wp = (exprP - 0.78) / 0.22;
          const jerk = Math.sin(wp * Math.PI);
          exprOffsetY = -jerk * 34;
          exprAngleZ = -jerk * 5;
          exprSquashY = jerk * 0.05;
          exprSquashX = -jerk * 0.03;
          exprBrowY = -jerk * 16;
        }
      }
    }
    const isHappy = isHappyEyes;
    const targetBlush = state.expr === "happy" ? exprEnv
      : state.expr === "shy" ? exprEnv * 1.25
      : state.expr === "angry" ? exprEnv * 0.90
      : state.expr === "wink" ? exprEnv * 0.55
      : 0;
    state.blushBoost = lerp(state.blushBoost, targetBlush, Math.min(1, dt * 12));

    // Occasionally switch idle facing naturally among front/left/right (like Android)
    if (!sleepy && !state.dock && !state.eating && state.t >= state.nextStanceSwitchAt) {
      state.nextStanceSwitchAt = state.t + 22 + Math.random() * 18;
      if (Math.random() < 0.28) {
        state.idleFacing = state.idleFacing === "left" ? "right" : "left";
      }
    }

    // 2. Natural blinking (exact Android blinkVal 1 -> 0 -> 1)
    if (store.settings.naturalBlink && !sleepy) {
      if (state.blinkPhase === 0 && state.t >= state.nextBlinkAt) state.blinkPhase = 1;
      if (state.blinkPhase === 1) {
        state.blinkVal -= dt * 11.5;
        if (state.blinkVal <= 0) {
          state.blinkVal = 0;
          state.blinkPhase = 2;
        }
      } else if (state.blinkPhase === 2) {
        state.blinkVal += dt * 9.5;
        if (state.blinkVal >= 1) {
          state.blinkVal = 1;
          state.blinkPhase = 0;
          state.nextBlinkAt = state.t + 2.6 + Math.random() * 2.8;
        }
      }
    } else {
      state.blinkVal = 1;
      state.blinkPhase = 0;
    }

    // 3. Global mouse gaze + natural idle saccades
    const hasLiveGaze = store.settings.eyeTracking && !sleepy && state.t - state.lastCursorMoveAt <= 3.2;
    let rawX = 0, rawY = 0;
    if (hasLiveGaze) {
      rawX = state.rawMouseX;
      rawY = state.rawMouseY;
    } else if (store.settings.eyeTracking && store.settings.idleSaccade && !sleepy) {
      if (state.t >= state.nextSaccadeAt) {
        state.nextSaccadeAt = state.t + 2.2 + Math.random() * 2.6;
        if (Math.random() < 0.35) {
          state.saccadeX = 0;
          state.saccadeY = 0;
        } else if (state.dock) {
          state.saccadeX = (Math.random() * 2 - 1) * 0.55;
          state.saccadeY = -0.62 + Math.random() * 0.75;
        } else {
          state.saccadeX = (Math.random() * 2 - 1) * 0.68;
          state.saccadeY = -0.42 + Math.random() * 0.77;
        }
      }
      rawX = state.saccadeX;
      rawY = state.saccadeY;
    }

    let mouseGazeX = rawX;
    let mouseGazeY = rawY;
    if (state.dock && hasLiveGaze) {
      // Rotate screen gaze vector into ±78° tilted head's local coordinates
      const edgeAngDeg = state.dock.side === 0 ? 78 : -78;
      const invRad = (-edgeAngDeg * Math.PI) / 180;
      const cA = Math.cos(invRad);
      const sA = Math.sin(invRad);
      mouseGazeX = (rawX * cA - rawY * sA) * 0.78;
      mouseGazeY = (rawX * sA + rawY * cA) * 0.78;
    }

    const eyeSpeed = state.eating ? 24 : hasLiveGaze ? 14 : 7.5;
    const targetEyeX = faceFrontForExpr && (exprEyeShiftX !== 0 || exprEyeShiftY !== 0) ? exprEyeShiftX : mouseGazeX;
    const targetEyeY = faceFrontForExpr && (exprEyeShiftX !== 0 || exprEyeShiftY !== 0) ? exprEyeShiftY : mouseGazeY;
    state.currEyeX = lerp(state.currEyeX, clamp(targetEyeX, -1, 1), Math.min(1, dt * eyeSpeed));
    state.currEyeY = lerp(state.currEyeY, clamp(targetEyeY, -1, 1), Math.min(1, dt * eyeSpeed));

    // Smooth 2.5D head parallax (no harsh side-head snapping on mouse move!)
    const targetHeadX = (store.settings.eyeTracking && !sleepy && !state.dock && state.idleFacing === "front" && state.expr === "neutral" ? rawX * 0.45 : 0) + exprHeadX;
    const targetHeadY = (store.settings.eyeTracking && !sleepy && !state.dock && state.expr === "neutral" ? rawY * 0.35 : 0) + exprHeadY;
    state.currHeadX = lerp(state.currHeadX, clamp(targetHeadX, -1.5, 1.5), Math.min(1, dt * 10));
    state.currHeadY = lerp(state.currHeadY, clamp(targetHeadY, -1.2, 1.2), Math.min(1, dt * 10));

    // 4. Smooth edge blend & side-head cross-fade (exact Android blend speeds)
    const isDocked = !!state.dock;
    const targetEdgeBlend = isDocked ? 1 : 0;
    const targetEdgeSlide = isDocked && state.dock.stage === "half" ? 1 : 0;
    state.currEdgeBlend = lerp(state.currEdgeBlend, targetEdgeBlend, Math.min(1, dt * 11));
    state.edgeSlide = lerp(state.edgeSlide, targetEdgeSlide, Math.min(1, dt * 12));

    const targetRightBlend = !faceFrontForExpr && ((isDocked && state.dock.side === 0) || (!isDocked && state.idleFacing === "right")) ? 1 : 0;
    const targetLeftBlend = !faceFrontForExpr && targetRightBlend < 0.5 && ((isDocked && state.dock.side === 1) || (!isDocked && state.idleFacing === "left")) ? 1 : 0;
    state.currRightBlend = lerp(state.currRightBlend, targetRightBlend, Math.min(1, dt * 12));
    state.currLeftBlend = lerp(state.currLeftBlend, targetLeftBlend, Math.min(1, dt * 12));

    // 5. Eating crumbs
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
        state.idleFacing = state.prevFacingBeforeEat || "left";
        triggerExpression("happy", 1.65);
      }
    }

    // 6. 2D Ballistic Hop Wandering
    let squashX = 1, squashY = 1, hopOffsetY = 0;
    if (state.hop) {
      const p = clamp((state.t - state.hop.startT) / state.hop.dur, 0, 1);
      if (p < 0.18) {
        const cp = p / 0.18;
        squashX = 1 + 0.09 * Math.sin(cp * Math.PI * 0.5);
        squashY = 1 - 0.10 * Math.sin(cp * Math.PI * 0.5);
        hopOffsetY = 5 * cp;
      } else if (p < 0.84) {
        const fp = (p - 0.18) / 0.66;
        const arc = Math.sin(fp * Math.PI) * state.hop.arcH;
        moveWindowPhys(lerp(state.hop.sx, state.hop.tx, fp), lerp(state.hop.sy, state.hop.ty, fp) - arc);
        squashX = 0.94;
        squashY = 1.07;
      } else {
        const lp = (p - 0.84) / 0.16;
        moveWindowPhys(state.hop.tx, state.hop.ty);
        squashX = 1 + 0.08 * Math.sin((1 - lp) * Math.PI);
        squashY = 1 - 0.09 * Math.sin((1 - lp) * Math.PI);
      }
      if (p >= 1) state.hop = null;
    } else if (state.t >= state.nextWanderAt) {
      triggerWanderHop();
    }

    // 7. Breathing, sway & spring physics (exact Android constants)
    const targetDragTilt = state.dragging ? clamp(state.dragVelX * 0.42, -14, 14) : 0;
    state.dragTiltDeg = lerp(state.dragTiltDeg, targetDragTilt, Math.min(1, dt * 12));
    state.dragVelX *= Math.pow(0.05, dt);

    const breath = Math.sin(state.t * (sleepy ? 1.25 : 2.1));
    const sway = Math.sin(state.t * (sleepy ? 0.7 : 1.35));
    const headAngleDeg = sway * 1.8 + exprAngleZ + state.dragTiltDeg;
    const headVel = (headAngleDeg - state.prevHeadAngleDeg) / Math.max(0.008, dt);
    state.prevHeadAngleDeg = headAngleDeg;

    state.bowVel += (-headVel * 0.38 + sway * 14 - 140 * state.bowPos - 10 * state.bowVel) * dt;
    state.bowPos = clamp(state.bowPos + state.bowVel * dt, -18, 18);
    state.wheatVel += (headVel * 0.34 - sway * 12 - 140 * state.wheatPos - 10 * state.wheatVel) * dt;
    state.wheatPos = clamp(state.wheatPos + state.wheatVel * dt, -18, 18);

    // ---- Render ----
    ctx.clearRect(0, 0, winLogicalW, winLogicalH);
    if (assetsReady && manifest) {
      const size = clamp(Number(store.settings.size) || 168, 100, 240);
      const fitScale = size / manifest.canvasW;
      const drawW = manifest.canvasW * fitScale;
      const drawH = manifest.canvasH * fitScale;

      let drawOriginX = winLogicalW * 0.5 + exprOffsetX * fitScale;
      let drawOriginY = winLogicalH - drawH * 0.44 - 18 + hopOffsetY + exprOffsetY * fitScale;
      squashX += exprSquashX;
      squashY += exprSquashY;
      let totalAngleDeg = headAngleDeg;

      if (state.currEdgeBlend > 0.005) {
        const b = state.currEdgeBlend;
        const edgeAng = state.lastEdgeSide === 0 ? 78 : -78;
        const depthModelPx = -24 + state.edgeSlide * 182;
        const [ex, ey] = computeEdgeOrigin(state.lastEdgeSide, depthModelPx, edgeAng, fitScale, winLogicalW, winLogicalH);
        drawOriginX = lerp(drawOriginX, ex, b);
        drawOriginY = lerp(drawOriginY, ey, b);
        totalAngleDeg = headAngleDeg + edgeAng * b;
      }

      const openR = isHappy ? 0 : clamp(state.blinkVal * exprEyeOpenR, 0, 1);
      const openL = isHappy ? 0 : clamp(state.blinkVal * exprEyeOpenL, 0, 1);
      const isClosedR = openR < 0.16 || isHappy;
      const isClosedL = openL < 0.16 || isHappy;
      const isClosed = isClosedR && isClosedL;
      const browMode = state.expr === "impatient" ? 1 : state.expr === "angry" ? 2 : state.expr === "disgust" ? 3 : 0;

      const trBlend = state.currRightBlend;
      const tlBlend = state.currLeftBlend;
      const frontAlpha = Math.max(0, 1 - Math.max(trBlend, tlBlend));

      if (frontAlpha > 0.01) {
        drawFrontHead(frontAlpha, drawOriginX, drawOriginY, fitScale, totalAngleDeg, breath, squashX, squashY, openR, openL, isClosedR, isClosedL, isHappy, browMode, exprMouthOpen, exprLidTilt, exprBrowY);
      }
      if (trBlend > 0.01) {
        drawSideHead(trBlend, "turnRight", true, drawOriginX, drawOriginY, fitScale, totalAngleDeg, breath, squashX, squashY, isClosed, isHappy, store.settings.eyeTracking && !sleepy && !isDocked);
      }
      if (tlBlend > 0.01) {
        drawSideHead(tlBlend, "turnLeft", false, drawOriginX, drawOriginY, fitScale, totalAngleDeg, breath, squashX, squashY, isClosed, isHappy, store.settings.eyeTracking && !sleepy && !isDocked);
      }

      if (state.eating) {
        drawCookieAnimation(drawOriginX, drawOriginY, fitScale, totalAngleDeg, breath, eatProgress);
      }
      if (state.expr !== "neutral") {
        drawExpressionOverlays(drawOriginX, drawOriginY, fitScale, totalAngleDeg, breath, state.expr);
      }

      if (isDocked) {
        const visW = Math.max(size * 0.56, (182 * state.edgeSlide + 180) * fitScale);
        headBox = {
          x: state.dock.side === 0 ? 0 : winLogicalW - visW,
          y: winLogicalH * 0.62 - size * 0.55,
          w: visW,
          h: size * 1.1,
        };
      } else {
        headBox = {
          x: drawOriginX - drawW * 0.45,
          y: drawOriginY - drawH * 0.48,
          w: drawW * 0.9,
          h: drawH * 0.92,
        };
      }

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
      if (state.dock) state.dock = null;
    }
    if (!state.dragMoved) return;

    state.dragVelX = e.screenX - state.lastDragX;
    state.lastDragX = e.screenX;

    moveWindowPhys(
      state.dragStartWinX + Math.round(dxCss * scale),
      state.dragStartWinY + Math.round(dyCss * scale)
    );
  });

  canvas.addEventListener("pointerup", (e) => {
    if (!state.dragging) return;
    state.dragging = false;
    canvas.classList.remove("dragging");
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch (_) {}

    if (state.dragMoved) {
      const scale = workArea.scale || 1;
      const physW = Math.round(winLogicalW * scale);
      const edgeThresh = Math.round(32 * scale);
      if (store.settings.edgeSnap) {
        if (winPhysX <= workArea.left + edgeThresh) dockToSide(0, "head");
        else if (winPhysX + physW >= workArea.right - edgeThresh) dockToSide(1, "head");
      }
      scheduleNextWander();
    } else {
      handlePetClick();
    }
    syncHitZone(true);
  });

  canvas.addEventListener("dblclick", () => {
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
    state.recentTapTimes = state.recentTapTimes.filter((ts) => now - ts <= 5.0);
    state.recentTapTimes.push(now);

    state.bowVel += (Math.random() - 0.5) * 65;
    state.wheatVel += (Math.random() - 0.5) * 70;

    if (now < state.impatientCooldownUntil && state.recentTapTimes.length >= 2) {
      triggerExpression("angry", 2.2, pick(VOICE_LINES.angry));
      state.impatientCooldownUntil = 0;
      state.recentTapTimes = [];
      return;
    }
    if (state.recentTapTimes.length >= 4) {
      triggerExpression("impatient", 2.0, pick(VOICE_LINES.impatient));
      state.impatientCooldownUntil = now + 12.0;
      state.recentTapTimes = [];
      return;
    }
    const cycle = ["happy", "wink", "shy", "surprised", "eat", "disgust", "nod", "shake"];
    const next = cycle[state.tapCycleIndex % cycle.length];
    state.tapCycleIndex++;
    if (next === "eat") {
      startEating();
    } else {
      const dur = next === "shy" ? 2.5 : next === "disgust" ? 2.0 : 1.75;
      triggerExpression(next, dur, pick(VOICE_LINES[next] || VOICE_LINES.happy));
    }
  }

  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const mw = 158, mh = 188;
    ctxMenu.style.left = `${clamp(e.clientX, 8, winLogicalW - mw - 8)}px`;
    ctxMenu.style.top = `${clamp(e.clientY, 8, winLogicalH - mh - 8)}px`;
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
    if (act === "dashboard" && invoke) invoke("open_dashboard").catch(() => {});
    else if (act === "eat") startEating();
    else if (act === "happy") triggerExpression("happy", 1.65, pick(VOICE_LINES.happy));
    else if (act === "dock") toggleDock();
    else if (act === "wander") {
      store.settings.wander = !store.settings.wander;
      showBubble(store.settings.wander ? "开启自由蹦跳啦！" : "好的，我乖乖待在原地～", 2400);
      if (invoke) invoke("save_store", { json: JSON.stringify(store) }).catch(() => {});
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

  // ---- Tauri IPC Events ----
  async function initTauriEvents() {
    if (!listen || !invoke) return;

    try {
      const saved = await invoke("load_store");
      if (saved && saved !== "{}") store = deepMergeStore(JSON.parse(saved));
    } catch (_) {}

    await refreshWorkArea();
    await applySizeAndBounds();

    await listen("global-cursor", (ev) => {
      const p = ev.payload;
      if (!p) return;
      winPhysX = p.win_x;
      winPhysY = p.win_y;
      if (p.scale) workArea.scale = p.scale;

      if (!store.settings.eyeTracking) {
        state.rawMouseX = 0;
        state.rawMouseY = 0;
        return;
      }

      const scale = p.scale || 1;
      const headCenterPhysX = p.win_x + (headBox.x + headBox.w * 0.5) * scale;
      const headCenterPhysY = p.win_y + (headBox.y + headBox.h * 0.5) * scale;
      const normX = Math.max(80 * scale, workArea.width * 0.28);
      const normY = Math.max(80 * scale, workArea.height * 0.24);

      state.rawMouseX = clamp((p.x - headCenterPhysX) / normX, -1, 1);
      state.rawMouseY = clamp((p.y - headCenterPhysY) / normY, -1, 1);
      state.lastCursorMoveAt = state.t;
    });

    await listen("store-updated", (ev) => {
      try {
        const prevInterval = store.settings.wanderInterval;
        store = deepMergeStore(JSON.parse(ev.payload));
        applySizeAndBounds();
        if (store.settings.wanderInterval !== prevInterval) {
          scheduleNextWander();
        }
      } catch (_) {}
    });

    await listen("pet-command", (ev) => {
      const cmd = ev.payload;
      if (cmd === "toggleDock") toggleDock();
      else if (cmd === "dockLeft") dockToSide(0, "head");
      else if (cmd === "dockRight") dockToSide(1, "head");
      else if (cmd === "eat") startEating();
      else if (cmd === "happy") triggerExpression("happy", 1.75, pick(VOICE_LINES.happy));
      else if (cmd === "impatient") triggerExpression("impatient", 2.0, pick(VOICE_LINES.impatient));
      else if (cmd === "disgust") triggerExpression("disgust", 2.0, pick(VOICE_LINES.disgust));
      else if (cmd === "angry") triggerExpression("angry", 2.2, pick(VOICE_LINES.angry));
      else if (cmd === "sleepy") triggerExpression("sleepy", 3.4, pick(VOICE_LINES.sleepy));
      else if (cmd === "wink") triggerExpression("wink", 1.5, pick(VOICE_LINES.wink));
      else if (cmd === "nod") triggerExpression("nod", 1.6, pick(VOICE_LINES.nod));
      else if (cmd === "shake") triggerExpression("shake", 1.7, pick(VOICE_LINES.shake));
      else if (cmd === "surprised") triggerExpression("surprised", 1.65, pick(VOICE_LINES.surprised));
      else if (cmd === "shy") triggerExpression("shy", 2.6, pick(VOICE_LINES.shy));
    });

    await listen("pet-reply", (ev) => {
      const text = String(ev.payload || "").trim();
      if (!text) return;
      if (/饼干|好吃|投喂|零食|饿|奶茶/.test(text)) {
        startEating();
        showBubble(text, 5500);
      } else if (/生气|发怒|气死|讨厌|别惹/.test(text)) {
        triggerExpression("angry", 2.2, text);
      } else if (/嫌弃|无语|笨蛋|哼/.test(text)) {
        triggerExpression("disgust", 2.0, text);
      } else if (/惊讶|哇|居然|真的吗|吓一跳/.test(text)) {
        triggerExpression("surprised", 1.65, text);
      } else if (/害羞|不好意思|脸红|夸我/.test(text)) {
        triggerExpression("shy", 2.6, text);
      } else if (/秘密|调皮|眨眼|嘿嘿/.test(text)) {
        triggerExpression("wink", 1.5, text);
      } else if (/不行|不要|才不是|不可以/.test(text)) {
        triggerExpression("shake", 1.7, text);
      } else if (/好的|没问题|当然|嗯嗯|收到/.test(text)) {
        triggerExpression("nod", 1.6, text);
      } else if (/困|晚安|想睡|打盹/.test(text)) {
        triggerExpression("sleepy", 3.4, text);
      } else {
        triggerExpression("happy", 1.75, text);
      }
    });
  }

  resizeCanvas();
  loadAssets().then(async () => {
    await initTauriEvents();
    showBubble("我来电脑桌面陪你啦！双击我可以聊天或设置～", 4500);
    requestAnimationFrame(tick);
  });
})();
