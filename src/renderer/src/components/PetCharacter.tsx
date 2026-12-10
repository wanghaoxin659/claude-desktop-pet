import React, { useEffect, useRef, useMemo, useState } from 'react';
import { usePetAPI } from '../hooks/usePetAPI';
import type { PetMood, PetAnimationState, PetConfig } from '@shared/types';

// ============ 配置区域 ============
interface CharacterImages {
  states: Partial<Record<PetMood, string>>;
  talkFrames?: string[];
  special?: { celebrate?: string[]; sleep?: string[]; think?: string[] };
  default: string;
}

const IMAGE_CONFIG: CharacterImages = {
  default: './assets/claude-normal.png',
  states: {
    neutral: './assets/claude-normal.png',
    happy: './assets/claude-normal.png',
    curious: './assets/claude-normal.png',
    thinking: './assets/claude-normal.png',
    sleepy: './assets/claude-normal.png',
    excited: './assets/claude-normal.png',
    concerned: './assets/claude-normal.png',
    proud: './assets/claude-normal.png',
  },
};

// ============ 内置备用角色 (SVG) ============
// 纯静态 SVG，所有动画靠 CSS 类名驱动，不走 JS 重渲染
const FALLBACK_SVG = (size: number, mood: PetMood) => {
  const cx = size / 2;
  const cy = size / 2;
  const scale = size / 200;

  const colors = {
    hair: '#6B4E3D',
    hairHighlight: '#8B6E4D',
    skin: '#FDE8D0',
    skinShadow: '#F5D6BA',
    eyeWhite: '#FFFFFF',
    pupil: {
      neutral: '#6366F1', happy: '#22C55E', curious: '#14B8A6',
      thinking: '#F97316', sleepy: '#8B5CF6', excited: '#F97316',
      concerned: '#EF4444', proud: '#EC4899',
    }[mood] || '#6366F1',
    blush: '#FECACA',
    mouth: '#374151',
  };

  const eyeShape = {
    neutral: { h: 1, w: 1, brow: 0 }, happy: { h: 0.6, w: 1.1, brow: -0.2 },
    curious: { h: 1.1, w: 0.9, brow: 0.3 }, thinking: { h: 0.7, w: 1, brow: 0.1 },
    sleepy: { h: 0.2, w: 1, brow: -0.1 }, excited: { h: 1.3, w: 1.2, brow: -0.3 },
    concerned: { h: 0.8, w: 0.9, brow: 0.4 }, proud: { h: 0.8, w: 1.1, brow: -0.2 },
  }[mood];

  return (
    <svg width={size} height={size} viewBox="0 0 200 200" className="pet-svg">
      <defs>
        <filter id="soft-shadow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur in="SourceAlpha" stdDeviation="4" result="blur" />
          <feOffset dx="0" dy="3" result="offsetBlur" />
          <feFlood flood-color="#000" flood-opacity="0.15" />
          <feComposite in2="offsetBlur" operator="in" />
          <feMerge><feMergeNode in="offsetBlur" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <filter id="blush-glow">
          <feGaussianBlur stdDeviation="8" result="blur" />
          <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>

      <g filter="url(#soft-shadow)" className="pet-body">
        {/* 头发 */}
        <g className="hair-back">
          <path d="M40,60 Q20,80 30,140 Q50,180 100,180 Q150,180 170,140 Q180,80 160,60 Q140,30 100,20 Q60,30 40,60" fill={colors.hair} />
          <path d="M50,70 Q35,90 45,130 Q60,160 100,160 Q140,160 155,130 Q165,90 150,70 Q130,50 100,40 Q70,50 50,70" fill={colors.hairHighlight} opacity="0.4" />
        </g>

        {/* 脸部 */}
        <ellipse cx={cx} cy={cy + 10 * scale} rx={70 * scale} ry={75 * scale} fill={colors.skin} />
        <ellipse cx={cx - 45 * scale} cy={cy + 20 * scale} rx={18 * scale} ry={12 * scale} fill={colors.skinShadow} opacity="0.5" />
        <ellipse cx={cx + 45 * scale} cy={cy + 20 * scale} rx={18 * scale} ry={12 * scale} fill={colors.skinShadow} opacity="0.5" />

        {/* 红晕 */}
        <ellipse cx={cx - 55 * scale} cy={cy + 25 * scale} rx={16 * scale} ry={10 * scale} fill={colors.blush} opacity="0.4" filter="url(#blush-glow)" />
        <ellipse cx={cx + 55 * scale} cy={cy + 25 * scale} rx={16 * scale} ry={10 * scale} fill={colors.blush} opacity="0.4" filter="url(#blush-glow)" />

        {/* 眉毛 - CSS 控制眨眼时上移 */}
        <g className="brows" stroke={colors.hair} strokeWidth={3 * scale} strokeLinecap="round" fill="none">
          <path d={`M${cx - 35 * scale},${cy - 45 * scale + eyeShape.brow * 10 * scale} Q${cx - 20 * scale},${cy - 55 * scale + eyeShape.brow * 10 * scale} ${cx - 5 * scale},${cy - 48 * scale + eyeShape.brow * 10 * scale}`} />
          <path d={`M${cx + 5 * scale},${cy - 48 * scale + eyeShape.brow * 10 * scale} Q${cx + 20 * scale},${cy - 55 * scale + eyeShape.brow * 10 * scale} ${cx + 35 * scale},${cy - 45 * scale + eyeShape.brow * 10 * scale}`} />
        </g>

        {/* 眼睛 - CSS 控制眨眼/视线 */}
        <g className="eyes">
          {['left', 'right'].map((side) => {
            const sx = side === 'left' ? -1 : 1;
            const eyeX = cx + sx * 28 * scale;
            const eyeY = cy - 20 * scale;
            const eyeW = 22 * scale * eyeShape.w;
            const eyeH = 26 * scale * eyeShape.h;

            return (
              <g key={side} className="eye" transform={`translate(${eyeX}, ${eyeY})`}>
                <ellipse className="eye-white" rx={eyeW} ry={eyeH} fill={colors.eyeWhite} stroke={colors.hair} strokeWidth={1.5 * scale} />
                <ellipse className="pupil" rx={eyeW * 0.45} ry={eyeH * 0.5} fill={colors.pupil} />
                <ellipse className="highlight-main" cx={-eyeW * 0.25} cy={-eyeH * 0.25} rx={eyeW * 0.18} ry={eyeH * 0.18} fill="rgba(255,255,255,0.95)" />
                <ellipse className="highlight-sub" cx={eyeW * 0.15} cy={eyeH * 0.15} rx={eyeW * 0.09} ry={eyeH * 0.09} fill="rgba(255,255,255,0.5)" />
                <g stroke={colors.hair} strokeWidth={1.5 * scale} strokeLinecap="round">
                  <line x1={-eyeW} y1={-eyeH * 0.1} x2={-eyeW * 0.3} y2={-eyeH * 0.4} />
                  <line x1={0} y1={-eyeH * 0.15} x2={0} y2={-eyeH * 0.45} />
                  <line x1={eyeW} y1={-eyeH * 0.1} x2={eyeW * 0.3} y2={-eyeH * 0.4} />
                </g>
              </g>
            );
          })}
        </g>

        {/* 嘴巴 - CSS 控制说话张合 */}
        <g className="mouth" transform={`translate(${cx}, ${cy + 45 * scale})`}>
          <path className="mouth-path" d={`M${-12 * scale},0 Q0,${mouthCurve * scale} ${12 * scale},0`} fill="none" stroke={colors.mouth} strokeWidth={2.5 * scale} strokeLinecap="round" />
          {(mood === 'happy' || mood === 'excited') && (
            <rect className="teeth" x={-4 * scale} y={0} width={8 * scale} height={3 * scale} fill="#FFFFFF" rx={1} />
          )}
        </g>

        {/* 发饰/呆毛 */}
        <g className="hair-detail" stroke={colors.hairHighlight} strokeWidth={1.5 * scale} strokeLinecap="round" opacity="0.5">
          <path d="M70,55 Q60,70 55,90" />
          <path d="M130,55 Q140,70 145,90" />
          <path className="ahoge" d={`M${cx - 5},${cy - 80} Q${cx - 20},${cy - 100} ${cx - 10},${cy - 90}`} strokeWidth={2 * scale} />
        </g>
      </g>
    </svg>
  );
};

// 为不同心情预计算 mouthCurve
const MOUTH_CURVE: Record<PetMood, number> = {
  neutral: 0, happy: -6, curious: -2, thinking: 1,
  sleepy: 1, excited: -8, concerned: 3, proud: -3,
};

// ============ 主组件 ============
interface PetCharacterProps {
  mood: PetMood;
  animation: PetAnimationState;
  size: number;
  config: PetConfig | null;
  direction?: 'left' | 'right';
  onClick?: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

const animFrames = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `./assets/anim/${name}-${i}.png`);

const FRAMES = {
  idle: animFrames('idle', 6),
  walkRight: animFrames('walk-right', 8),
  walkLeft: animFrames('walk-left', 8),
  wave: animFrames('wave', 4),
  sit: animFrames('sit', 5),
  think: animFrames('think', 8),
  sleep: animFrames('sleep', 6),
  shy: animFrames('shy', 6),
  bow: animFrames('bow', 6),
};

export function PetCharacter({ mood, animation, size, config, direction = 'right', onClick, onContextMenu }: PetCharacterProps) {
  const { petAPI } = usePetAPI();
  const [frameIndex, setFrameIndex] = useState(0);
  const [currentMood, setCurrentMood] = useState(mood);
  const [currentAnimation, setCurrentAnimation] = useState(animation);
  const [imageError, setImageError] = useState(false);
  const [talkPhase, setTalkPhase] = useState(0);

  const animationStartRef = useRef(Date.now());

  // Listen for animation/mood changes from main process
  useEffect(() => {
    const unsubAnim = petAPI.onSetAnimation?.((data) => {
      setCurrentAnimation(data.animation);
      if (data.duration !== undefined && data.duration > 0) {
        setTimeout(() => setCurrentAnimation('idle'), data.duration);
      }
    });
    const unsubMood = petAPI.onSetMood?.((newMood) => {
      setCurrentMood(newMood);
    });
    return () => { unsubAnim?.(); unsubMood?.(); };
  }, [petAPI]);

  useEffect(() => { setCurrentMood(mood); }, [mood]);
  useEffect(() => { setCurrentAnimation(animation); }, [animation]);

  const { frames, fps, isLooping, cssClass } = useMemo(() => {
    const now = Date.now();

    if (currentAnimation === 'walk') {
      animationStartRef.current = now;
      return direction === 'left'
        ? { frames: FRAMES.walkLeft, fps: 12, isLooping: true, cssClass: 'anim-walk' }
        : { frames: FRAMES.walkRight, fps: 12, isLooping: true, cssClass: 'anim-walk' };
    }
    if (currentAnimation === 'sleep' || currentMood === 'sleepy') {
      return { frames: FRAMES.sleep, fps: 2, isLooping: true, cssClass: 'anim-sleep' };
    }
    if (currentAnimation === 'think' || currentMood === 'thinking') {
      return { frames: FRAMES.think, fps: 4, isLooping: true, cssClass: 'anim-think' };
    }
    if (currentAnimation === 'celebrate' || currentMood === 'happy' || currentMood === 'excited' || currentMood === 'proud') {
      return { frames: FRAMES.wave, fps: 10, isLooping: false, cssClass: 'anim-wave' };
    }
    if (currentAnimation === 'concerned' || currentMood === 'concerned') {
      return { frames: FRAMES.shy, fps: 5, isLooping: false, cssClass: 'anim-shy' };
    }
    if (currentAnimation === 'curious' || currentMood === 'curious') {
      return { frames: FRAMES.bow, fps: 6, isLooping: false, cssClass: 'anim-bow' };
    }
    if (currentAnimation === 'drag') {
      return { frames: FRAMES.sit, fps: 3, isLooping: true, cssClass: 'anim-sit' };
    }
    return { frames: FRAMES.idle, fps: 3, isLooping: false, cssClass: 'anim-idle' };
  }, [currentMood, currentAnimation, direction]);

  // 预加载
  useEffect(() => {
    Object.values(FRAMES).flat().forEach((src) => { const img = new Image(); img.src = src; });
  }, []);

  useEffect(() => { setFrameIndex(0); animationStartRef.current = Date.now(); }, [frames]);

  // 帧推进
  useEffect(() => {
    if (frames.length <= 1) return;
    let finished = false;
    const interval = setInterval(() => {
      setFrameIndex((prev) => {
        const next = prev + 1;
        if (next >= frames.length) {
          if (isLooping) return 0;
          if (!finished) { finished = true; return frames.length - 1; }
          return prev;
        }
        return next;
      });
    }, Math.round(1000 / fps));
    return () => clearInterval(interval);
  }, [frames, fps, isLooping]);

  // 说话嘴部相位
  useEffect(() => {
    if (currentAnimation === 'talk') {
      const id = setInterval(() => setTalkPhase(Math.random()), 120);
      return () => clearInterval(id);
    } else { setTalkPhase(0); }
  }, [currentAnimation]);

  // 随机 CSS 变量（每个实例不同，避免同步眨眼/视线）
  const blinkDelayRef = useRef(1 + Math.random() * 3); // 1-4s
  const lookDelayRef = useRef(Math.random() * 2); // 0-2s
  const lookXRef = useRef((Math.random() - 0.5) * 6); // -3 到 3px
  const lookYRef = useRef((Math.random() - 0.5) * 4); // -2 到 2px

  const accentColors: Record<PetMood, string> = {
    happy: 'var(--claude-green)', curious: 'var(--claude-teal)', thinking: 'var(--claude-orange)',
    sleepy: 'var(--claude-purple)', excited: 'var(--claude-orange)', concerned: 'var(--claude-red)',
    proud: 'var(--claude-pink)', neutral: 'var(--claude-purple)',
  };

  const currentAccent = accentColors[currentMood];
  const currentFrame = frames[frameIndex % frames.length];
  const mouthCurve = MOUTH_CURVE[currentMood];

  return (
    <div
      className={`pet-character ${cssClass}`}
      style={{
        width: size, height: size,
        filter: `drop-shadow(0 8px 24px ${currentAccent}40)`,
        transition: 'filter 300ms ease, transform 100ms ease',
        '--mouth-curve': mouthCurve,
        '--talk-phase': talkPhase,
        '--blink-delay': blinkDelayRef.current,
        '--look-delay': lookDelayRef.current,
        '--look-x': lookXRef.current,
        '--look-y': lookYRef.current,
      }}
      role="img"
      aria-label={`Claude 桌宠，当前心情：${currentMood}`}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      {!imageError && (
        <img
          className="pet-sprite"
          src={currentFrame}
          alt={`Claude - ${mood}`}
          width={size} height={size}
          draggable={false}
          onError={() => setImageError(true)}
          style={{ width: '100%', height: '100%', objectFit: 'contain', objectPosition: 'center bottom', pointerEvents: 'auto', userSelect: 'none' }}
        />
      )}

      {imageError && (
        <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {FALLBACK_SVG(size, currentMood)}
        </div>
      )}

      <div className="mood-dot" style={{ background: currentAccent, boxShadow: `0 0 8px ${currentAccent}` }} />
    </div>
  );
}

export function PetCharacterSVG({ mood, animation, size, config }: PetCharacterProps) {
  const [talkPhase, setTalkPhase] = useState(0);
  useEffect(() => {
    if (animation === 'talk') {
      const id = setInterval(() => setTalkPhase(Math.random()), 150);
      return () => clearInterval(id);
    } else { setTalkPhase(0); }
  }, [animation]);
  const accentColors: Record<PetMood, string> = {
    happy: 'var(--claude-green)', curious: 'var(--claude-teal)', thinking: 'var(--claude-orange)',
    sleepy: 'var(--claude-purple)', excited: 'var(--claude-orange)', concerned: 'var(--claude-red)',
    proud: 'var(--claude-pink)', neutral: 'var(--claude-purple)',
  };
  const blinkDelay = 1 + Math.random() * 3;
  const lookDelay = Math.random() * 2;
  const lookX = (Math.random() - 0.5) * 6;
  const lookY = (Math.random() - 0.5) * 4;
  return (
    <div
      className="pet-character-svg"
      style={{
        width: size, height: size,
        filter: `drop-shadow(0 8px 24px ${accentColors[mood]}40)`,
        '--blink-delay': blinkDelay,
        '--look-delay': lookDelay,
        '--look-x': lookX,
        '--look-y': lookY,
      }}
    >
      {FALLBACK_SVG(size, mood)}
    </div>
  );
}