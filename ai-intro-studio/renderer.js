/**
 * AI 片头动画 60fps Canvas 2D 渲染引擎
 * 支持 6 种视频比例智能响应式构图、12 家官方 SVG Logo（+ 自定义 Logo 上传）、
 * 暗夜 / 明亮双主题、精准帧级打字机排版、贝塞尔鼠标瞄准点击与发送气泡转场。
 */

const ASPECT_PRESETS = {
  "3:4": { label: "3:4 小红书/竖版图文", width: 1080, height: 1440, short: "3:4" },
  "9:16": { label: "9:16 抖音/Reels竖屏", width: 1080, height: 1920, short: "9:16" },
  "16:9": { label: "16:9 B站/YouTube横屏", width: 1920, height: 1080, short: "16:9" },
  "1:1": { label: "1:1 方形社媒/封面", width: 1080, height: 1080, short: "1:1" },
  "4:3": { label: "4:3 经典演示横版", width: 1440, height: 1080, short: "4:3" },
  "21:9": { label: "21:9 电影超宽银幕", width: 2560, height: 1080, short: "21:9" },
};

const FONT_STACK =
  '"PingFang SC", "Microsoft YaHei UI", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif';

// 基础缓动函数
const Ease = {
  clamp: (v, min = 0, max = 1) => Math.max(min, Math.min(max, v)),
  lerp: (a, b, t) => a + (b - a) * t,
  outCubic: (t) => 1 - Math.pow(1 - Ease.clamp(t), 3),
  inOutCubic: (t) => {
    const x = Ease.clamp(t);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  },
  inOutQuad: (t) => {
    const x = Ease.clamp(t);
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  },
  outQuart: (t) => 1 - Math.pow(1 - Ease.clamp(t), 4),
  // 阻尼弹簧近似（丝滑过冲回弹）
  spring: (t, damping = 0.72) => {
    const x = Ease.clamp(t);
    if (x === 0 || x === 1) return x;
    const freq = 9.5;
    const decay = Math.exp(-x * (5.2 + damping * 4));
    return 1 - decay * Math.cos(x * freq);
  },
};

/**
 * 构建拟人化逐字时间戳，供画面渲染与音频引擎共用（0ms 同步）
 */
function buildTimeline(text, durationSec, enableBubbleTransition = true) {
  const chars = Array.from(text || "");
  const typeStart = durationSec * 0.075;
  const typeEnd = durationSec * (enableBubbleTransition ? 0.625 : 0.68);
  const clickDown = durationSec * (enableBubbleTransition ? 0.795 : 0.85);
  const clickUp = clickDown + Math.min(0.10, durationSec * 0.032);
  const sendTrigger = clickUp;

  const weights = chars.map((ch) => {
    if (ch === "\n") return 1.8;
    if ("，,。；;！？!?".includes(ch)) return 2.1;
    if (ch === " ") return 0.7;
    if (ch.charCodeAt(0) < 128) return 0.85;
    return 1.15;
  });

  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const charTimes = [];
  let acc = 0;
  for (let i = 0; i < chars.length; i++) {
    const t = i === 0 ? typeStart : typeStart + (acc / totalW) * (typeEnd - typeStart);
    acc += weights[i];
    charTimes.push({
      index: i,
      char: chars[i],
      time: t,
      isSpaceOrPunct: " ，,。；;！？!?\n".includes(chars[i]),
      isFinal: i === chars.length - 1,
    });
  }

  return {
    chars,
    charTimes,
    duration: durationSec,
    typeStart,
    typeEnd: charTimes.length ? charTimes[charTimes.length - 1].time : typeStart,
    cursorEnterStart: Math.max(typeStart + 0.1, clickDown - durationSec * 0.21),
    cursorArriveTime: clickDown - durationSec * 0.035,
    hoverStartTime: clickDown - durationSec * 0.055,
    clickDown,
    clickUp,
    sendTrigger,
  };
}

/**
 * 矢量 SVG 品牌 Logo 缓存（按暗夜 / 明亮模式动态替换 currentColor）
 */
class LogoImageCache {
  constructor() {
    this.cache = new Map();
  }

  getLogo(brand, theme, customImg) {
    if (customImg) return customImg;
    const key = `${brand.id}_${theme}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const fg = theme === "dark" ? "#F4F4F4" : "#141414";
    let svg = brand.svg
      .replace(/currentColor/g, fg)
      .replace(/width="1em"/g, 'width="256"')
      .replace(/height="1em"/g, 'height="256"');
    if (!svg.includes("xmlns=")) {
      svg = svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
    }

    const img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    this.cache.set(key, img);
    return img;
  }
}

/**
 * 绘制圆角矩形路径
 */
function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * 精准文本自动换行（支持中英文混排、显式换行符、标点避头）
 */
function wrapTextLines(ctx, text, maxWidth) {
  if (!text) return [""];
  const paragraphs = text.split("\n");
  const lines = [];
  const noLineStart = "，。！？；：、,.!?;:)）】》」";

  for (const para of paragraphs) {
    if (para === "") {
      lines.push("");
      continue;
    }
    const chars = Array.from(para);
    let current = "";
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const test = current + ch;
      if (ctx.measureText(test).width > maxWidth && current.length > 0) {
        // 如果当前字符是避头标点，尽量留在行尾不孤单掉到下行首
        if (noLineStart.includes(ch) && ctx.measureText(test).width <= maxWidth + 24) {
          lines.push(test);
          current = "";
        } else {
          lines.push(current);
          current = ch === " " ? "" : ch;
        }
      } else {
        current = test;
      }
    }
    if (current.length > 0) lines.push(current);
  }
  return lines.length ? lines : [""];
}

/**
 * 绘制各类精细极简线条图标
 */
function drawSidebarIcon(ctx, x, y, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = size * 0.08;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  roundRectPath(ctx, x, y, size, size * 0.85, size * 0.16);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + size * 0.34, y);
  ctx.lineTo(x + size * 0.34, y + size * 0.85);
  ctx.stroke();
  ctx.restore();
}

function drawNewChatIcon(ctx, x, y, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = size * 0.08;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const r = size * 0.16;
  ctx.beginPath();
  ctx.moveTo(x + size * 0.55, y + size * 0.08);
  ctx.lineTo(x + r, y + size * 0.08);
  ctx.quadraticCurveTo(x, y + size * 0.08, x, y + size * 0.08 + r);
  ctx.lineTo(x, y + size * 0.92 - r);
  ctx.quadraticCurveTo(x, y + size * 0.92, x + r, y + size * 0.92);
  ctx.lineTo(x + size * 0.86 - r, y + size * 0.92);
  ctx.quadraticCurveTo(x + size * 0.86, y + size * 0.92, x + size * 0.86, y + size * 0.92 - r);
  ctx.lineTo(x + size * 0.86, y + size * 0.45);
  ctx.stroke();

  // 小铅笔斜线
  ctx.beginPath();
  ctx.moveTo(x + size * 0.36, y + size * 0.60);
  ctx.lineTo(x + size * 0.88, y + size * 0.08);
  ctx.stroke();
  ctx.restore();
}

function drawChevronDown(ctx, cx, cy, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = size * 0.13;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.32, cy - size * 0.12);
  ctx.lineTo(cx, cy + size * 0.22);
  ctx.lineTo(cx + size * 0.32, cy - size * 0.12);
  ctx.stroke();
  ctx.restore();
}

function drawPlusIcon(ctx, cx, cy, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = size * 0.11;
  ctx.lineCap = "round";
  const h = size * 0.32;
  ctx.beginPath();
  ctx.moveTo(cx, cy - h);
  ctx.lineTo(cx, cy + h);
  ctx.moveTo(cx - h, cy);
  ctx.lineTo(cx + h, cy);
  ctx.stroke();
  ctx.restore();
}

function drawGlobeIcon(ctx, cx, cy, r, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, r * 0.18);
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(cx, cy, r * 0.45, r, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - r, cy);
  ctx.lineTo(cx + r, cy);
  ctx.stroke();
  ctx.restore();
}

function drawSparkIcon(ctx, cx, cy, r, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, r * 0.18);
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.quadraticCurveTo(cx, cy, cx + r, cy);
  ctx.quadraticCurveTo(cx, cy, cx, cy + r);
  ctx.quadraticCurveTo(cx, cy, cx - r, cy);
  ctx.quadraticCurveTo(cx, cy, cx, cy - r);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

function drawMicIcon(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.085;
  ctx.lineCap = "round";
  roundRectPath(ctx, cx - s * 0.14, cy - s * 0.38, s * 0.28, s * 0.48, s * 0.14);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy - s * 0.02, s * 0.28, 0.1 * Math.PI, 0.9 * Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy + s * 0.26);
  ctx.lineTo(cx, cy + s * 0.40);
  ctx.stroke();
  ctx.restore();
}

function drawUpArrow(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.13;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx, cy + s * 0.30);
  ctx.lineTo(cx, cy - s * 0.30);
  ctx.moveTo(cx - s * 0.26, cy - s * 0.04);
  ctx.lineTo(cx, cy - s * 0.30);
  ctx.lineTo(cx + s * 0.26, cy - s * 0.04);
  ctx.stroke();
  ctx.restore();
}

/**
 * 绘制精致 macOS 风格鼠标指针（箭头 & 点击手型）
 */
function drawCursor(ctx, x, y, scale, isHand, pressed, theme) {
  ctx.save();
  ctx.translate(x, y);
  const s = scale * (pressed ? 0.88 : 1.0);
  ctx.scale(s, s);
  ctx.shadowColor = theme === "dark" ? "rgba(0,0,0,0.58)" : "rgba(0,0,0,0.28)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 6;

  if (isHand) {
    // 热点位于食指尖端 (11.5, 3.5) -> 缩放后偏移
    ctx.scale(1.82, 1.82);
    ctx.translate(-12.2, -4.0);
    const p = new Path2D(
      "M11.6 3.5C10.5 3.5 9.6 4.4 9.6 5.5V16.2L7.3 13.9C6.4 13.0 5.0 13.0 4.1 13.9C3.2 14.8 3.2 16.2 4.1 17.1L10.7 24.4C11.9 25.8 13.6 26.6 15.5 26.6H20.2C23.8 26.6 26.5 23.8 26.5 20.1V13.8C26.5 12.6 25.6 11.7 24.4 11.7C23.9 11.7 23.4 11.9 23.1 12.2C22.9 11.1 22.0 10.3 20.8 10.3C20.2 10.3 19.7 10.5 19.3 10.9C19.0 9.9 18.1 9.2 17.0 9.2C16.4 9.2 15.8 9.4 15.4 9.8V5.5C15.4 4.4 14.5 3.5 13.4 3.5H11.6Z"
    );
    ctx.fillStyle = "#FFFFFF";
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 1.65;
    ctx.lineJoin = "round";
    ctx.fill(p);
    ctx.stroke(p);

    ctx.shadowColor = "transparent";
    ctx.beginPath();
    ctx.moveTo(15.4, 13.5);
    ctx.lineTo(15.4, 16.6);
    ctx.moveTo(19.2, 13.5);
    ctx.lineTo(19.2, 16.6);
    ctx.moveTo(23.0, 14.2);
    ctx.lineTo(23.0, 16.8);
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 1.3;
    ctx.lineCap = "round";
    ctx.stroke();
  } else {
    ctx.scale(1.68, 1.68);
    ctx.translate(-5, -3);
    const p = new Path2D("M5 3L5 25.8L10.8 20.4L14.8 28.4L18.4 26.6L14.4 18.6L22.2 18.4L5 3Z");
    ctx.fillStyle = "#111111";
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 2.0;
    ctx.lineJoin = "round";
    ctx.fill(p);
    ctx.stroke(p);
  }
  ctx.restore();
}

/**
 * 核心渲染器类
 */
class IntroCanvasRenderer {
  constructor() {
    this.logoCache = new LogoImageCache();
  }

  /**
   * 渲染指定时刻 t (秒) 的单帧画面
   */
  renderFrame(ctx, state, timeline, t) {
    const preset = ASPECT_PRESETS[state.aspect] || ASPECT_PRESETS["3:4"];
    const W = preset.width;
    const H = preset.height;
    const isLandscape = W > H;
    const isUltraWide = W / H > 2.0;
    const isSquare = Math.abs(W - H) < 40;

    const brand = state.brand;
    const theme = state.theme; // 'dark' | 'light'
    const pal = theme === "dark" ? brand.dark : brand.light;

    // 统一缩放基数
    const u = Math.min(W, H) / 1080;

    // 1. 计算当前打字进度与阶段状态
    let typedCount = 0;
    for (let i = 0; i < timeline.charTimes.length; i++) {
      if (t >= timeline.charTimes[i].time) typedCount = i + 1;
      else break;
    }
    const typedText = timeline.chars.slice(0, typedCount).join("");
    const fullText = state.promptText || "";

    const isSent = state.enableBubble && t >= timeline.sendTrigger;
    const hasText = typedCount > 0 && !isSent;

    // 2. 精准测算多行文本与自适应输入框几何尺寸
    const inputW = isUltraWide
      ? Math.round(W * 0.48)
      : isLandscape
      ? Math.min(1160, Math.round(W * 0.65))
      : Math.round(W * 0.865);
    const inputX = Math.round((W - inputW) / 2);

    const fontSize = Math.round((isLandscape ? 38 : 40) * u);
    const lineHeight = Math.round(fontSize * 1.48);
    const padLeft = Math.round(34 * u);
    const padRight = Math.round(64 * u);
    const padTop = Math.round(30 * u);
    const padBottom = Math.round(22 * u);
    const btnBarH = Math.round(62 * u);

    ctx.font = `400 ${fontSize}px ${FONT_STACK}`;
    const fullLines = wrapTextLines(ctx, fullText, inputW - padLeft - padRight);
    const visibleLines = Math.max(2, Math.min(5, fullLines.length));
    const textAreaH = visibleLines * lineHeight + Math.round(14 * u);
    const baseInputH = padTop + textAreaH + btnBarH + padBottom;

    // 垂直基准定位（确保欢迎语 + 输入框在所有 6 种比例下都处于黄金重心）
    const greetingBlockH = state.showGreeting ? Math.round((isLandscape ? 168 : 194) * u) : 0;
    const gapBetweenGreetingAndInput = state.showGreeting ? Math.round((isLandscape ? 34 : 44) * u) : 0;
    const totalCenterBlockH = greetingBlockH + gapBetweenGreetingAndInput + baseInputH;
    const centerBlockTop = Math.round(
      (H - totalCenterBlockH) / 2 + (isLandscape ? 16 : isSquare ? 14 : 24) * u
    );

    const baseInputY = centerBlockTop + greetingBlockH + gapBetweenGreetingAndInput;

    // 3. 发送后转场弹性曲线
    const sendElapsed = Math.max(0, t - timeline.sendTrigger);
    const sendSpring = isSent ? Ease.spring(Math.min(1, sendElapsed / 0.44), 0.78) : 0;

    // 发送后输入框沉降到底部安全位置
    const sentInputH = Math.round(182 * u);
    const sentInputY = H - sentInputH - Math.round((isLandscape ? 64 : 88) * u);
    const inputY = isSent ? Ease.lerp(baseInputY, sentInputY, sendSpring) : baseInputY;
    const inputH = isSent ? Ease.lerp(baseInputH, sentInputH, sendSpring) : baseInputH;

    // 发送按钮精确圆心坐标（点击前位于 baseInputY，鼠标 100% 精准锁死此坐标）
    const sendBtnSize = Math.round(62 * u);
    const sendBtnRightPad = Math.round(24 * u);
    const sendCxBase = inputX + inputW - sendBtnRightPad - sendBtnSize / 2;
    const sendCyBase = baseInputY + baseInputH - padBottom - sendBtnSize / 2;
    const sendCxNow = sendCxBase;
    const sendCyNow = inputY + inputH - padBottom - sendBtnSize / 2;

    // 4. 电影感微镜头动画（克制推进，6 种比例均严格不裁边）
    const introAlpha = Ease.outCubic(t / 0.20);
    const introScale = Ease.lerp(0.96, 1.0, Ease.outCubic(t / 0.28));
    let cameraScale = introScale;
    let cameraPanX = 0;
    let cameraPanY = 0;

    if (state.enableCameraMotion) {
      const typingZoom =
        0.03 * Ease.inOutQuad((t - timeline.typeStart) / Math.max(0.2, timeline.typeEnd - timeline.typeStart));

      let focusFactor = 0;
      if (t >= timeline.cursorEnterStart && t <= timeline.clickUp) {
        focusFactor = Ease.inOutCubic(
          (t - timeline.cursorEnterStart) / Math.max(0.1, timeline.clickDown - timeline.cursorEnterStart)
        );
      } else if (t > timeline.clickUp) {
        focusFactor = 1 - Ease.inOutCubic((t - timeline.clickUp) / 0.42);
      }

      const maxExtraZoom = isLandscape ? 0.055 : 0.036;
      cameraScale = introScale + typingZoom + focusFactor * maxExtraZoom;
      cameraPanX = -focusFactor * (isLandscape ? 24 : 12) * u;
      cameraPanY = -focusFactor * (isLandscape ? 16 : 16) * u;
    }

    // ==================== 开始清屏与绘制 ====================
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = pal.bgMid;
    ctx.fillRect(0, 0, W, H);

    // 舞台整体透明度 + 镜头变换
    ctx.globalAlpha = introAlpha;
    ctx.translate(W / 2 + cameraPanX, H * 0.54 + cameraPanY);
    ctx.scale(cameraScale, cameraScale);
    ctx.translate(-W / 2, -H * 0.54);

    // A. 背景柔光径向渐变 + 品牌顶部微氛围光
    const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.42, 0, W * 0.5, H * 0.48, Math.max(W, H) * 0.78);
    bgGrad.addColorStop(0, pal.bgCenter);
    bgGrad.addColorStop(0.58, pal.bgMid);
    bgGrad.addColorStop(1, pal.bgEdge);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(-100, -100, W + 200, H + 200);

    const glowGrad = ctx.createRadialGradient(W * 0.5, -H * 0.05, 0, W * 0.5, -H * 0.05, Math.max(W, H) * 0.48);
    glowGrad.addColorStop(0, pal.glow);
    glowGrad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glowGrad;
    ctx.fillRect(0, 0, W, H * 0.6);

    // B. 顶部导航栏
    const topBarPadX = Math.round((isLandscape ? 46 : 42) * u);
    const topBarY = Math.round((isLandscape ? 44 : 56) * u);
    const iconColor = pal.muted;
    const iconSz = Math.round(28 * u);

    drawSidebarIcon(ctx, topBarPadX, topBarY - iconSz * 0.42, iconSz, iconColor);
    drawNewChatIcon(ctx, topBarPadX + Math.round(48 * u), topBarY - iconSz * 0.46, iconSz, iconColor);

    // 厂商名称 + 版本下拉箭头
    const nameX = topBarPadX + Math.round(104 * u);
    const displayName = (state.brandName || brand.name).trim() || brand.name;
    ctx.font = `600 ${Math.round(31 * u)}px ${FONT_STACK}`;
    ctx.fillStyle = pal.text;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(displayName, nameX, topBarY);
    const nameW = ctx.measureText(displayName).width;

    // 如果有子型号/版本角标（轻巧高级）
    let chevX = nameX + nameW + Math.round(18 * u);
    if (brand.badge && !state.customBrandNameEdited) {
      ctx.font = `500 ${Math.round(20 * u)}px ${FONT_STACK}`;
      ctx.fillStyle = pal.muted;
      ctx.fillText(brand.badge, nameX + nameW + Math.round(12 * u), topBarY + Math.round(1 * u));
      chevX = nameX + nameW + Math.round(26 * u) + ctx.measureText(brand.badge).width;
    }
    drawChevronDown(ctx, chevX, topBarY + Math.round(1 * u), Math.round(20 * u), pal.muted);

    // 右上角：虚线圆 + 渐变用户头像
    const avatarR = Math.round(21 * u);
    const avatarCx = W - topBarPadX - avatarR;
    const avatarCy = topBarY;

    ctx.save();
    ctx.strokeStyle = pal.muted;
    ctx.lineWidth = Math.max(1.5, 1.8 * u);
    ctx.setLineDash([4 * u, 4 * u]);
    ctx.beginPath();
    ctx.arc(avatarCx - Math.round(58 * u), avatarCy, Math.round(13 * u), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const avGrad = ctx.createLinearGradient(
      avatarCx - avatarR,
      avatarCy - avatarR,
      avatarCx + avatarR,
      avatarCy + avatarR
    );
    avGrad.addColorStop(0, brand.avatarBg[0]);
    avGrad.addColorStop(1, brand.avatarBg[1]);
    ctx.fillStyle = avGrad;
    ctx.beginPath();
    ctx.arc(avatarCx, avatarCy, avatarR, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = `700 ${Math.round(19 * u)}px ${FONT_STACK}`;
    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(brand.avatarText || "A", avatarCx, avatarCy + Math.round(1 * u));

    // C. 欢迎区（官方矢量 Logo 徽章 + 欢迎语）
    const logoImg = this.logoCache.getLogo(brand, theme, state.customLogoImg);
    if (state.showGreeting) {
      const headerOpacity = isSent ? Ease.clamp(1 - sendSpring * 1.55) : 1;
      const headerOffsetY = isSent ? -44 * u * sendSpring : 0;
      if (headerOpacity > 0.01) {
        ctx.save();
        ctx.globalAlpha *= headerOpacity;

        const badgeR = Math.round((isLandscape ? 42 : 46) * u);
        const badgeCx = W / 2;
        const badgeCy = centerBlockTop + badgeR + headerOffsetY;

        // 圆形微光底座
        ctx.save();
        ctx.shadowColor = theme === "dark" ? "rgba(0,0,0,0.32)" : "rgba(15,23,42,0.10)";
        ctx.shadowBlur = 28 * u;
        ctx.shadowOffsetY = 10 * u;
        ctx.fillStyle =
          theme === "dark" ? "rgba(255,255,255,0.055)" : "rgba(255,255,255,0.92)";
        ctx.beginPath();
        ctx.arc(badgeCx, badgeCy, badgeR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle =
          theme === "dark" ? "rgba(255,255,255,0.10)" : "rgba(15,23,42,0.08)";
        ctx.lineWidth = Math.max(1, 1.4 * u);
        ctx.beginPath();
        ctx.arc(badgeCx, badgeCy, badgeR, 0, Math.PI * 2);
        ctx.stroke();

        // 绘制官方矢量 Logo（或用户上传自定义 Logo）
        if (logoImg && logoImg.complete && logoImg.naturalWidth > 0) {
          const logoBox = Math.round(badgeR * 1.16);
          const ratio = Math.min(logoBox / logoImg.naturalWidth, logoBox / logoImg.naturalHeight);
          const dw = logoImg.naturalWidth * ratio;
          const dh = logoImg.naturalHeight * ratio;
          ctx.drawImage(logoImg, badgeCx - dw / 2, badgeCy - dh / 2, dw, dh);
        }

        // 欢迎主标题
        const greetingText = state.greetingText || brand.greeting;
        const gFontSize = Math.round((isLandscape ? 44 : 46) * u);
        ctx.font = `600 ${gFontSize}px ${FONT_STACK}`;
        ctx.fillStyle = pal.text;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(
          greetingText,
          W / 2,
          badgeCy + badgeR + Math.round((isLandscape ? 48 : 54) * u)
        );
        ctx.restore();
      }
    }

    // D. 发送后的用户消息气泡 + AI 启动响应行
    if (isSent) {
      const chatTop = Math.round((isLandscape ? 148 : 206) * u);
      const bubbleOpacity = Ease.clamp(sendSpring / 0.36);
      const bubbleSlideY = Ease.lerp(280 * u, 0, sendSpring);
      const bubbleScale = Ease.lerp(0.94, 1.0, sendSpring);

      ctx.save();
      ctx.globalAlpha *= bubbleOpacity;

      const bFontSize = Math.round((isLandscape ? 33 : 36) * u);
      const bLineH = Math.round(bFontSize * 1.46);
      ctx.font = `400 ${bFontSize}px ${FONT_STACK}`;
      const bMaxTextW = Math.round(inputW * 0.78);
      const bLines = wrapTextLines(ctx, fullText, bMaxTextW);
      let maxMeasured = 0;
      for (const ln of bLines) maxMeasured = Math.max(maxMeasured, ctx.measureText(ln).width);

      const bPadX = Math.round(32 * u);
      const bPadY = Math.round(22 * u);
      const bW = Math.min(inputW * 0.86, maxMeasured + bPadX * 2);
      const bH = bLines.length * bLineH + bPadY * 2;
      const bX = inputX + inputW - bW;
      const bY = chatTop + bubbleSlideY;

      ctx.save();
      ctx.translate(bX + bW, bY + bH);
      ctx.scale(bubbleScale, bubbleScale);
      ctx.translate(-(bX + bW), -(bY + bH));

      ctx.shadowColor = theme === "dark" ? "rgba(0,0,0,0.28)" : "rgba(15,23,42,0.08)";
      ctx.shadowBlur = 30 * u;
      ctx.shadowOffsetY = 12 * u;
      roundRectPath(ctx, bX, bY, bW, bH, Math.round(28 * u));
      ctx.fillStyle = pal.bubbleBg;
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = pal.inputBorder;
      ctx.lineWidth = Math.max(1, 1.2 * u);
      ctx.stroke();

      ctx.fillStyle = pal.text;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      bLines.forEach((ln, idx) => {
        ctx.fillText(ln, bX + bPadX, bY + bPadY + idx * bLineH + Math.round(4 * u));
      });
      ctx.restore();

      // AI 响应启动行（Logo 小头像 + 脉冲光球 + 状态文案）
      const aiDelay = Math.max(0, sendElapsed - 0.08);
      const aiSpring = Ease.spring(Math.min(1, aiDelay / 0.36), 0.8);
      if (aiSpring > 0.01) {
        ctx.save();
        ctx.globalAlpha *= Ease.clamp(aiSpring * 1.4);
        const aiRowY = chatTop + bH + Math.round(52 * u) + Ease.lerp(18 * u, 0, aiSpring);
        const aiAvR = Math.round(25 * u);
        const aiAvCx = inputX + aiAvR;

        ctx.fillStyle = theme === "dark" ? "#262626" : "#FFFFFF";
        ctx.beginPath();
        ctx.arc(aiAvCx, aiRowY, aiAvR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = pal.inputBorderActive;
        ctx.lineWidth = Math.max(1, 1.2 * u);
        ctx.stroke();

        if (logoImg && logoImg.complete && logoImg.naturalWidth > 0) {
          const sBox = Math.round(aiAvR * 1.15);
          const ratio = Math.min(sBox / logoImg.naturalWidth, sBox / logoImg.naturalHeight);
          const dw = logoImg.naturalWidth * ratio;
          const dh = logoImg.naturalHeight * ratio;
          ctx.drawImage(logoImg, aiAvCx - dw / 2, aiRowY - dh / 2, dw, dh);
        }

        // 脉动发光圆球
        const pulse = 0.76 + 0.24 * Math.sin(sendElapsed * Math.PI * 6.5);
        const orbCx = aiAvCx + aiAvR + Math.round(30 * u);
        const orbR = Math.round(10.5 * u * pulse);
        ctx.save();
        ctx.shadowColor = pal.sendBg;
        ctx.shadowBlur = 20 * u;
        ctx.fillStyle = pal.sendBg;
        ctx.beginPath();
        ctx.arc(orbCx, aiRowY, orbR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // 状态文字
        const replyStatus = (state.replyStatus || "").trim();
        if (replyStatus) {
          ctx.font = `500 ${Math.round(27 * u)}px ${FONT_STACK}`;
          ctx.fillStyle = pal.muted;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(replyStatus, orbCx + Math.round(24 * u), aiRowY + Math.round(1 * u));
        }
        ctx.restore();
      }
      ctx.restore();
    }

    // ==================== E. 核心主角：胶囊输入框 ====================
    ctx.save();
    ctx.shadowColor =
      theme === "dark"
        ? hasText
          ? "rgba(0,0,0,0.52)"
          : "rgba(0,0,0,0.38)"
        : hasText
        ? "rgba(15,23,42,0.14)"
        : "rgba(15,23,42,0.09)";
    ctx.shadowBlur = (hasText ? 68 : 50) * u;
    ctx.shadowOffsetY = (hasText ? 26 : 18) * u;
    roundRectPath(ctx, inputX, inputY, inputW, inputH, Math.round(34 * u));
    ctx.fillStyle = pal.inputBg;
    ctx.fill();
    ctx.shadowColor = "transparent";

    ctx.strokeStyle = hasText ? pal.inputBorderActive : pal.inputBorder;
    ctx.lineWidth = Math.max(1.2, 1.6 * u);
    ctx.stroke();
    ctx.restore();

    // 输入框文本内容与插入光标
    const textX = inputX + padLeft;
    const textY = inputY + padTop;
    const isTypingNow = t >= timeline.typeStart && t <= timeline.typeEnd + 0.1;
    const caretAlpha = isSent
      ? 0
      : isTypingNow
      ? 1
      : 0.25 + 0.75 * Math.abs(Math.sin(t * Math.PI * 2.2));

    ctx.font = `400 ${fontSize}px ${FONT_STACK}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";

    if (!isSent && typedCount === 0) {
      // 占位提示 + 起始闪烁光标
      const placeholder = brand.placeholder || "询问任何问题";
      ctx.fillStyle = pal.muted;
      ctx.fillText(placeholder, textX + Math.round(10 * u), textY);

      if (caretAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha *= caretAlpha;
        ctx.fillStyle = pal.text;
        roundRectPath(ctx, textX, textY + Math.round(2 * u), Math.max(3, 3.5 * u), Math.round(fontSize * 1.06), 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (!isSent) {
      // 逐字输入中的真实多行排版
      const curLines = wrapTextLines(ctx, typedText, inputW - padLeft - padRight);
      ctx.fillStyle = pal.text;
      curLines.forEach((ln, idx) => {
        ctx.fillText(ln, textX, textY + idx * lineHeight);
      });
      // 紧贴最后一个字符的圆角插入光标
      if (caretAlpha > 0.01) {
        const lastIdx = curLines.length - 1;
        const lastW = ctx.measureText(curLines[lastIdx]).width;
        ctx.save();
        ctx.globalAlpha *= caretAlpha;
        ctx.fillStyle = pal.text;
        roundRectPath(
          ctx,
          textX + lastW + Math.round(5 * u),
          textY + lastIdx * lineHeight + Math.round(2 * u),
          Math.max(3, 3.5 * u),
          Math.round(fontSize * 1.08),
          2
        );
        ctx.fill();
        ctx.restore();
      }
    } else {
      // 发送后输入框回归待机提示
      ctx.font = `400 ${Math.round(33 * u)}px ${FONT_STACK}`;
      ctx.fillStyle = pal.muted;
      ctx.fillText(brand.placeholder || "询问任何问题", textX, textY);
    }

    // ==================== F. 输入框底部操作栏（+ / 胶囊标签 / 麦克风 / 发送键） ====================
    const barCenterY = sendCyNow;
    const pillH = Math.round(50 * u);
    const pillBorder =
      theme === "dark" ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.13)";
    const pillTextColor = theme === "dark" ? "#D4D4D8" : "#3F3F46";

    // 左下角 + 圆形按钮
    const plusCx = inputX + padLeft + Math.round(24 * u);
    ctx.strokeStyle = pillBorder;
    ctx.lineWidth = Math.max(1.2, 1.5 * u);
    ctx.beginPath();
    ctx.arc(plusCx, barCenterY, Math.round(25 * u), 0, Math.PI * 2);
    ctx.stroke();
    drawPlusIcon(ctx, plusCx, barCenterY, Math.round(34 * u), pillTextColor);

    // 底部功能胶囊标签
    if (state.showPills) {
      const pills = (state.pillsText || "")
        .split(/[,，/]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 3);
      let cursorPillX = plusCx + Math.round(39 * u);
      const pillFont = `500 ${Math.round(22 * u)}px ${FONT_STACK}`;
      ctx.font = pillFont;

      pills.forEach((label, idx) => {
        const tw = ctx.measureText(label).width;
        const pw = Math.round(tw + 62 * u);
        if (cursorPillX + pw > sendCxNow - Math.round(120 * u)) return;

        roundRectPath(ctx, cursorPillX, barCenterY - pillH / 2, pw, pillH, pillH / 2);
        ctx.strokeStyle = pillBorder;
        ctx.lineWidth = Math.max(1.2, 1.5 * u);
        ctx.stroke();

        const icx = cursorPillX + Math.round(26 * u);
        if (idx === 0) {
          drawGlobeIcon(ctx, icx, barCenterY, Math.round(9.5 * u), pillTextColor);
        } else {
          drawSparkIcon(ctx, icx, barCenterY, Math.round(9.5 * u), pillTextColor);
        }

        ctx.fillStyle = pillTextColor;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(label, icx + Math.round(18 * u), barCenterY + Math.round(1 * u));
        cursorPillX += pw + Math.round(14 * u);
      });
    }

    // 麦克风图标
    drawMicIcon(ctx, sendCxNow - Math.round(70 * u), barCenterY, Math.round(32 * u), pal.muted);

    // 发送圆钮状态（激活弹跳 / Hover / Click Down / 光波涟漪 / 停止方块）
    const isHoveringBtn = t >= timeline.hoverStartTime && t < timeline.sendTrigger + 0.06;
    const isClickingBtn = t >= timeline.clickDown && t < timeline.clickUp;

    let btnScale = 1.0;
    if (t >= timeline.clickDown) {
      const dtClick = t - timeline.clickDown;
      if (dtClick < 0.05) {
        btnScale = Ease.lerp(1.06, 0.83, Ease.outCubic(dtClick / 0.05));
      } else if (dtClick < 0.14) {
        btnScale = Ease.lerp(0.83, 1.02, Ease.outCubic((dtClick - 0.05) / 0.09));
      } else {
        btnScale = Ease.lerp(1.02, 1.0, Ease.clamp((dtClick - 0.14) / 0.12));
      }
    } else if (isHoveringBtn) {
      const ht = Ease.outCubic((t - timeline.hoverStartTime) / 0.09);
      btnScale = Ease.lerp(1.0, 1.08, ht);
    } else if (typedCount > 0) {
      const act = Ease.spring(Math.min(1, (t - timeline.typeStart) / 0.25), 0.65);
      btnScale = 0.92 + 0.08 * act;
    }

    // 点击波纹光环
    const rippleElapsed = t - timeline.clickDown;
    if (rippleElapsed >= 0 && rippleElapsed <= 0.42) {
      const rp = Ease.outCubic(rippleElapsed / 0.42);
      const rAlpha = rp < 0.22 ? Ease.lerp(0.85, 0.65, rp / 0.22) : Ease.lerp(0.65, 0, (rp - 0.22) / 0.78);
      ctx.save();
      ctx.globalAlpha *= rAlpha;
      ctx.strokeStyle = pal.sendBg;
      ctx.lineWidth = Math.max(2, 3 * u);
      ctx.beginPath();
      ctx.arc(sendCxNow, sendCyNow, (sendBtnSize / 2) * Ease.lerp(1.0, 2.35, rp), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 发送按键本体
    ctx.save();
    ctx.translate(sendCxNow, sendCyNow);
    ctx.scale(btnScale, btnScale);

    const activeBtn = hasText || isSent;
    if (isClickingBtn || isHoveringBtn) {
      ctx.shadowColor = pal.sendBg;
      ctx.shadowBlur = (isClickingBtn ? 34 : 24) * u;
    } else if (activeBtn) {
      ctx.shadowColor = theme === "dark" ? "rgba(0,0,0,0.35)" : "rgba(15,23,42,0.16)";
      ctx.shadowBlur = 16 * u;
      ctx.shadowOffsetY = 5 * u;
    }

    ctx.fillStyle = activeBtn ? pal.sendBg : pal.sendDisabledBg;
    ctx.beginPath();
    ctx.arc(0, 0, sendBtnSize / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = "transparent";

    if (isSent) {
      // 发送后变为停止小方块
      const sq = Math.round(20 * u);
      roundRectPath(ctx, -sq / 2, -sq / 2, sq, sq, Math.round(4 * u));
      ctx.fillStyle = pal.sendFg;
      ctx.fill();
    } else {
      drawUpArrow(ctx, 0, 0, Math.round(34 * u), activeBtn ? pal.sendFg : pal.sendDisabledFg);
    }
    ctx.restore();

    // G. 底部极简免责小字
    ctx.font = `400 ${Math.round(19 * u)}px ${FONT_STACK}`;
    ctx.fillStyle = pal.muted;
    ctx.globalAlpha *= 0.72;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(brand.disclaimer || `${displayName} 也可能会犯错。请核查重要信息。`, W / 2, H - Math.round(26 * u));
    ctx.globalAlpha = introAlpha;

    // ==================== H. 贝塞尔丝滑鼠标光标 ====================
    const cursorFadeIn = Ease.clamp((t - timeline.cursorEnterStart) / 0.12);
    const cursorExitStart = timeline.clickUp + 0.08;
    const cursorFadeOut = 1 - Ease.clamp((t - cursorExitStart) / 0.28);
    const cursorAlpha = cursorFadeIn * cursorFadeOut;

    if (cursorAlpha > 0.01) {
      const enterProgress = Ease.outQuart(
        (t - timeline.cursorEnterStart) / Math.max(0.1, timeline.cursorArriveTime - timeline.cursorEnterStart)
      );
      const p0x = Math.min(W - 10, sendCxBase + Math.round(190 * u));
      const p0y = Math.min(H - 10, sendCyBase + Math.round(340 * u));
      const p1x = sendCxBase - Math.round(68 * u);
      const p1y = sendCyBase + Math.round(190 * u);
      const p2x = sendCxBase + Math.round(2 * u);
      const p2y = sendCyBase + Math.round(2 * u);

      const inv = 1 - enterProgress;
      let cx = inv * inv * p0x + 2 * inv * enterProgress * p1x + enterProgress * enterProgress * p2x;
      let cy = inv * inv * p0y + 2 * inv * enterProgress * p1y + enterProgress * enterProgress * p2y;

      const exitProgress = Ease.inOutCubic((t - cursorExitStart) / 0.30);
      cx += exitProgress * 64 * u;
      cy += exitProgress * 82 * u;

      ctx.save();
      ctx.globalAlpha *= cursorAlpha;
      drawCursor(ctx, cx, cy, u, t >= timeline.hoverStartTime, isClickingBtn, theme);
      ctx.restore();
    }

    ctx.restore();
  }
}

window.ASPECT_PRESETS = ASPECT_PRESETS;
window.buildTimeline = buildTimeline;
window.IntroCanvasRenderer = IntroCanvasRenderer;
