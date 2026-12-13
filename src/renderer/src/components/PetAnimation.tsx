import React, { useEffect, useRef, useState, useCallback } from 'react';
import { usePetAPI } from '../hooks/usePetAPI';
import type { PetMood, PetAnimationState, PetConfig } from '@shared/types';

// ============ aboutme-pets Claude 动作包 ============
// 素材由 scripts/prepare_pet_assets.py 预处理：
//   - 原始每帧 640x360，角色只占中间约 260x285（浪费 60% 画布）
//   - 预处理后裁剪到角色区域，并缩放到 256px 高（WebP，合计约 20MB）
//   - 运行时按裁剪后的 frameWidth/frameHeight 逐帧绘制，不再压扁角色

interface PetActionMeta {
  id: string;
  name: string;
  category: string;
  file: string;
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
  frameCount: number;
  fps: number;
  facing: 'left' | 'right';
  sourceOffset?: { x: number; y: number };
  /** 可选：VP9-alpha WebM 版本（体积约为精灵图的 1/6），有就优先用视频渲染 */
  video?: string;
}

type PetAnimations = Record<string, PetActionMeta>;

// 内部状态/心情 -> 动作 key（对应 public/assets/pets/claude/<key>.webp）
const ACTION_MAP: Record<PetAnimationState | PetMood, string> = {
  idle: 'idle',
  walk: 'walk',
  sleep: 'sleep',
  think: 'think',
  talk: 'talk',
  celebrate: 'celebrate',
  concerned: 'concerned',
  curious: 'curious',
  drag: 'drag',
  wave: 'wave',
  sit: 'sit',
  shy: 'shy',
  bow: 'bow',
  // 新增：直接映射所有 27 个动作
  dance: 'dance',
  wake: 'wake',
  yawn: 'yawn',
  look: 'look',
  rubeyes: 'rubeyes',
  proud: 'proud',
  sway: 'sway',
  run: 'run',
  wind: 'wind',
  breath: 'breath',
  busy: 'busy',
  tidy: 'tidy',
  laugh: 'laugh',
  angry: 'angry',
  happy: 'happy',
  // 心情
  neutral: 'idle',
  sleepy: 'sleep',
  excited: 'celebrate',
  thinking: 'think',
};

const MANIFEST_URL = './assets/pets/claude/manifest.json';
// 每张精灵图解码后占用几十 MB，只缓存最近用过的几张，避免随机换动作时内存爆掉
const MAX_CACHED_IMAGES = 16;

let manifestCache: PetAnimations | null = null;
let manifestPromise: Promise<PetAnimations> | null = null;
const imageCache = new Map<string, HTMLImageElement>();

function loadManifest(): Promise<PetAnimations> {
  if (manifestCache) return Promise.resolve(manifestCache);
  if (!manifestPromise) {
    manifestPromise = fetch(MANIFEST_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`manifest ${r.status}`);
        return r.json();
      })
      .then((json) => {
        manifestCache = json;
        return json;
      })
      .catch((e) => {
        manifestPromise = null;
        throw e;
      });
  }
  return manifestPromise;
}

function loadImage(key: string, meta: PetActionMeta): Promise<HTMLImageElement> {
  const cached = imageCache.get(key);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      imageCache.set(key, img);
      // 简单 LRU：超出上限时丢掉最早缓存的图（正在显示的那张仍被组件引用，不会被回收）
      while (imageCache.size > MAX_CACHED_IMAGES) {
        const oldest = imageCache.keys().next().value as string | undefined;
        if (!oldest) break;
        imageCache.delete(oldest);
      }
      resolve(img);
    };
    img.onerror = () => reject(new Error(`无法加载 ${meta.file}`));
    img.src = meta.file;
  });
}

// ============ 精灵图播放器 ============

interface SpritesheetPlayerProps {
  actionKey: string;
  meta: PetActionMeta;
  size: number;
  loop?: boolean;
  direction?: 'left' | 'right';
  onComplete?: () => void;
  /** 角色实际占位（相对画布左上角，CSS 像素），用于精确的边界限制 */
  onContentBox?: (box: { x: number; y: number; width: number; height: number }) => void;
  /** 统一参考高度：所有动作按同一个像素比例绘制，避免宽动作（道具/特效）把身体缩小 */
  referenceHeight?: number;
}

export function SpritesheetPlayer({ actionKey, meta, size, loop = true, direction = 'left', onComplete, onContentBox, referenceHeight }: SpritesheetPlayerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const frameRef = useRef(0);
  const lastTickRef = useRef(0);
  const loopRef = useRef(loop);
  const directionRef = useRef(direction);
  const onCompleteRef = useRef(onComplete);
  const onContentBoxRef = useRef(onContentBox);

  loopRef.current = loop;
  directionRef.current = direction;
  onCompleteRef.current = onComplete;
  onContentBoxRef.current = onContentBox;

  // 设备像素比，保证高分屏不糊
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const draw = useCallback((frame: number) => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { frameWidth: fw, frameHeight: fh, columns: cols } = meta;
    const col = frame % cols;
    const row = Math.floor(frame / cols);

    // 所有动作统一按同一个参考高度缩放：宽动作只是道具/特效更宽，身体不会被缩小
    const refH = referenceHeight || fh;
    const scale = (size * dpr) / refH;
    const dw = fw * scale;
    const dh = fh * scale;
    const dx = (size * dpr - dw) / 2;
    const dy = (size * dpr - dh) / 2;

    // 上报角色实际占位（CSS 像素），供外部做精确边界限制
    onContentBoxRef.current?.({
      x: dx / dpr,
      y: dy / dpr,
      width: dw / dpr,
      height: dh / dpr,
    });

    ctx.clearRect(0, 0, size * dpr, size * dpr);
    ctx.save();
    if (directionRef.current === 'right' && meta.facing === 'left') {
      ctx.translate(size * dpr, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(img, col * fw, row * fh, fw, fh, dx, dy, dw, dh);
    } else {
      ctx.drawImage(img, col * fw, row * fh, fw, fh, dx, dy, dw, dh);
    }
    ctx.restore();
  }, [meta, size, dpr, referenceHeight]);

  useEffect(() => {
    let cancelled = false;
    frameRef.current = 0;
    lastTickRef.current = performance.now();

    loadImage(actionKey, meta)
      .then((img) => {
        if (cancelled) return;
        imgRef.current = img;
        draw(0);
      })
      .catch((err) => console.error('[SpritesheetPlayer]', err));

    const tick = (now: number) => {
      rafRef.current = requestAnimationFrame(tick);
      if (!imgRef.current) return;
      const frameDur = 1000 / meta.fps;
      if (now - lastTickRef.current < frameDur) return;
      lastTickRef.current = now;
      const next = frameRef.current + 1;
      if (next >= meta.frameCount) {
        if (loopRef.current) {
          frameRef.current = 0;
        } else {
          frameRef.current = meta.frameCount - 1;
          draw(frameRef.current);
          onCompleteRef.current?.();
          if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
          return;
        }
      } else {
        frameRef.current = next;
      }
      draw(frameRef.current);
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [actionKey, meta, draw]);

  return (
    <canvas
      ref={canvasRef}
      width={Math.round(size * dpr)}
      height={Math.round(size * dpr)}
      style={{ width: size, height: size, display: 'block' }}
    />
  );
}

// ============ WebM 视频播放器（瘦身版素材） ============
// VP9-alpha WebM 体积约为精灵图的 1/6，插件版用它把 166 个动作从 266MB 压到 ~40MB

interface VideoPlayerProps {
  actionKey: string;
  meta: PetActionMeta;
  size: number;
  direction?: 'left' | 'right';
  onContentBox?: (box: { x: number; y: number; width: number; height: number }) => void;
  referenceHeight?: number;
}

function VideoPlayer({ actionKey, meta, size, direction = 'left', onContentBox, referenceHeight }: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const { frameWidth: fw, frameHeight: fh } = meta;
  const refH = referenceHeight || fh;
  const scale = size / refH;
  const dw = fw * scale;
  const dh = fh * scale;
  const dx = (size - dw) / 2;
  const dy = (size - dh) / 2;
  const flip = direction === 'right' && meta.facing === 'left';

  useEffect(() => {
    onContentBox?.({ x: dx, y: dy, width: dw, height: dh });
  }, [onContentBox, dx, dy, dw, dh]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const play = () => v.play().catch(() => {});
    play();
    v.addEventListener('canplay', play);
    return () => v.removeEventListener('canplay', play);
  }, [actionKey]);

  return (
    <video
      key={actionKey}
      ref={videoRef}
      src={meta.video}
      autoPlay
      muted
      loop
      playsInline
      preload="auto"
      onError={() => console.error('[VideoPlayer] 无法播放', meta.video)}
      style={{
        position: 'absolute',
        left: dx,
        top: dy,
        width: dw,
        height: dh,
        transform: flip ? 'scaleX(-1)' : undefined,
        pointerEvents: 'none',
        WebkitUserDrag: 'none',
      } as React.CSSProperties}
    />
  );
}

// ============ SVG 兜底宠物 ============

function FallbackPet({ size, mood }: { size: number; mood: PetMood }) {
  const cx = size / 2;
  const cy = size / 2;
  const scale = size / 200;
  const pupil: Record<PetMood, string> = {
    happy: '#22C55E', curious: '#14B8A6', thinking: '#F97316',
    sleepy: '#8B5CF6', excited: '#F97316', concerned: '#EF4444',
    proud: '#EC4899', neutral: '#6366F1',
  };
  return (
    <svg width={size} height={size} viewBox="0 0 200 200" style={{ width: size, height: size }}>
      <g>
        <ellipse cx={cx} cy={cy + 10 * scale} rx={70 * scale} ry={75 * scale} fill="#FDE8D0" />
        <ellipse cx={cx - 55 * scale} cy={cy + 25 * scale} rx={16 * scale} ry={10 * scale} fill="#FECACA" opacity="0.4" />
        <ellipse cx={cx + 55 * scale} cy={cy + 25 * scale} rx={16 * scale} ry={10 * scale} fill="#FECACA" opacity="0.4" />
        <ellipse cx={cx - 28 * scale} cy={cy - 20 * scale} rx={22 * scale} ry={26 * scale} fill="#FFF" stroke="#6B4E3D" strokeWidth={1.5 * scale} />
        <ellipse cx={cx + 28 * scale} cy={cy - 20 * scale} rx={22 * scale} ry={26 * scale} fill="#FFF" stroke="#6B4E3D" strokeWidth={1.5 * scale} />
        <ellipse cx={cx - 28 * scale} cy={cy - 20 * scale} rx={10 * scale} ry={13 * scale} fill={pupil[mood]} />
        <ellipse cx={cx + 28 * scale} cy={cy - 20 * scale} rx={10 * scale} ry={13 * scale} fill={pupil[mood]} />
        <path
          d={`M${cx - 12 * scale},${cy + 45 * scale} Q${cx},${cy + 55 * scale} ${cx + 12 * scale},${cy + 45 * scale}`}
          fill="none" stroke="#374151" strokeWidth={2.5 * scale} strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

// ============ 主组件 ============

interface PetAnimationProps {
  mood: PetMood;
  animation: PetAnimationState;
  size: number;
  config: PetConfig | null;
  direction?: 'left' | 'right';
  onClick?: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** 角色实际占位（相对画布左上角，CSS 像素），用于精确的边界限制 */
  onContentBox?: (box: { x: number; y: number; width: number; height: number }) => void;
  /** 空闲时是否每隔几秒自动换一个动作 */
  autoPlay?: boolean;
}

export function PetAnimation({ mood, animation, size, config, direction = 'right', onClick, onContextMenu, onContentBox, autoPlay = true }: PetAnimationProps) {
  const { petAPI } = usePetAPI();
  const [currentMood, setCurrentMood] = useState(mood);
  const [currentAnimation, setCurrentAnimation] = useState(animation);
  const [manifest, setManifest] = useState<PetAnimations | null>(manifestCache);
  const [error, setError] = useState<string | null>(null);
  const [extraAction, setExtraAction] = useState<string | null>(null);
  const actionTimerRef = useRef<number | null>(null);

  useEffect(() => {
    loadManifest()
      .then((m) => {
        setManifest(m);
        // 把动作清单注册给主进程，右键菜单/托盘菜单按分类展示全部动作
        const actions = Object.entries(m).map(([key, meta]) => ({
          key,
          name: meta.name || key,
          category: meta.category || '其他',
        }));
        petAPI.registerActions?.(actions);
      })
      .catch((e) => setError(e.message));
  }, [petAPI]);

  useEffect(() => {
    const unsubAnim = petAPI.onSetAnimation?.((data) => {
      // 拖拽期间保持「悬空」姿态，忽略其他动作的排队/超时事件
      if (currentAnimationRef.current === 'drag') return;
      setCurrentAnimation(data.animation);
      if (actionTimerRef.current !== null) {
        window.clearTimeout(actionTimerRef.current);
        actionTimerRef.current = null;
      }
      if (data.duration !== undefined && data.duration > 0) {
        // 动作播完后自动回到待机
        actionTimerRef.current = window.setTimeout(() => {
          actionTimerRef.current = null;
          if (currentAnimationRef.current !== 'drag') setCurrentAnimation('idle');
        }, data.duration);
      }
    });
    const unsubMood = petAPI.onSetMood?.((newMood) => setCurrentMood(newMood));
    return () => {
      unsubAnim?.();
      unsubMood?.();
      if (actionTimerRef.current !== null) window.clearTimeout(actionTimerRef.current);
    };
  }, [petAPI]);

  useEffect(() => { setCurrentMood(mood); }, [mood]);
  useEffect(() => { setCurrentAnimation(animation); }, [animation]);

  const accentColors: Record<PetMood, string> = {
    happy: 'var(--claude-green)', curious: 'var(--claude-teal)', thinking: 'var(--claude-orange)',
    sleepy: 'var(--claude-purple)', excited: 'var(--claude-orange)', concerned: 'var(--claude-red)',
    proud: 'var(--claude-pink)', neutral: 'var(--claude-purple)',
  };
  const accent = accentColors[currentMood];

  // 动作 key 既支持内部状态名（idle/walk...），也支持动作包里的原始 key（中文动作名）
  const actionKey =
    extraAction ||
    (manifest && manifest[currentAnimation] ? currentAnimation : null) ||
    ACTION_MAP[currentAnimation] ||
    ACTION_MAP[currentMood] ||
    'idle';
  const meta = manifest?.[actionKey];

  const lastAutoActionRef = useRef<string | null>(null);
  const autoActionEndRef = useRef<number | null>(null);
  // 供 IPC 回调判断当前是否正在拖拽
  const currentAnimationRef = useRef(currentAnimation);
  currentAnimationRef.current = currentAnimation;

  // 空闲时每隔几秒自动换一个动作，让桌宠一直在动
  // 拖动 / 聊天 / 点击反应 / 面板打开时暂停
  useEffect(() => {
    if (!manifest || !autoPlay || currentAnimation !== 'idle' || extraAction) return;
    const timer = window.setTimeout(() => {
      const candidates = Object.keys(manifest).filter((k) => k !== 'idle' && k !== 'drag');
      if (!candidates.length) return;
      let key = candidates[Math.floor(Math.random() * candidates.length)];
      // 避免连续两次抽到同一个动作
      if (key === lastAutoActionRef.current && candidates.length > 1) {
        key = candidates[(candidates.indexOf(key) + 1 + Math.floor(Math.random() * (candidates.length - 1))) % candidates.length];
      }
      lastAutoActionRef.current = key;
      const meta = manifest[key];
      const naturalMs = meta ? (meta.frameCount / meta.fps) * 1000 : 5000;
      const holdMs = Math.min(6500, Math.max(3500, naturalMs * 0.65));
      setExtraAction(key);
      if (autoActionEndRef.current !== null) window.clearTimeout(autoActionEndRef.current);
      autoActionEndRef.current = window.setTimeout(() => {
        autoActionEndRef.current = null;
        setExtraAction(null);
      }, holdMs);
    }, 2500 + Math.random() * 3000);
    return () => window.clearTimeout(timer);
  }, [currentAnimation, extraAction, manifest, autoPlay]);

  // 点击 / 拖拽 / 聊天等状态变化时，立刻打断自动动作
  useEffect(() => {
    if (currentAnimation !== 'idle') setExtraAction(null);
  }, [currentAnimation]);

  useEffect(() => {
    return () => {
      if (autoActionEndRef.current !== null) window.clearTimeout(autoActionEndRef.current);
    };
  }, []);

  if (error) {
    return (
      <div className="pet-animation-error" style={{ width: size, height: size, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        动画加载失败
      </div>
    );
  }

  if (!meta) {
    return <FallbackPet size={size} mood={currentMood} />;
  }

  return (
    <div
      className="pet-animation"
      style={{
        width: size,
        height: size,
        // 与精灵图 canvas 的裁切行为保持一致：道具超出角色框的部分不显示
        overflow: 'hidden',
        filter: `drop-shadow(0 6px 18px ${accent}38)`,
      }}
      role="img"
      aria-label={`Claude 桌宠，当前状态：${currentAnimation}`}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      {meta.video ? (
        <VideoPlayer
          actionKey={actionKey}
          meta={meta}
          size={size}
          direction={direction}
          onContentBox={onContentBox}
          referenceHeight={manifest?.['idle']?.frameHeight}
        />
      ) : (
        <SpritesheetPlayer
          actionKey={actionKey}
          meta={meta}
          size={size}
          loop
          direction={direction}
          onContentBox={onContentBox}
          referenceHeight={manifest?.['idle']?.frameHeight}
        />
      )}
    </div>
  );
}

// 旧接口兼容（设置面板等处可能引用）
export function PetAnimationSVG({ mood, size }: PetAnimationProps) {
  return <FallbackPet size={size} mood={mood} />;
}
