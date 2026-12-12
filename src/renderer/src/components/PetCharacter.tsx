import React, { useEffect, useState } from 'react';
import type { PetMood, PetAnimationState, PetConfig } from '@shared/types';
import { PetAnimation, PetAnimationSVG } from './PetAnimation';

interface PetCharacterProps {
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

// 主角色：使用 aboutme-pets 预处理后的本地精灵图
export function PetCharacter({ mood, animation, size, config, direction = 'right', onClick, onContextMenu, onContentBox, autoPlay = true }: PetCharacterProps) {
  const [currentMood, setCurrentMood] = useState(mood);
  const [currentAnimation, setCurrentAnimation] = useState(animation);

  // 动画/心情的实时 IPC 订阅统一由 PetAnimation 处理，这里只同步 props
  useEffect(() => { setCurrentMood(mood); }, [mood]);
  useEffect(() => { setCurrentAnimation(animation); }, [animation]);

  return (
    <PetAnimation
      mood={currentMood}
      animation={currentAnimation}
      size={size}
      config={config}
      direction={direction}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onContentBox={onContentBox}
      autoPlay={autoPlay}
    />
  );
}

// SVG 备用版本（极端情况下的兜底）
export function PetCharacterSVG({ mood, animation, size, config, direction = 'right', onClick, onContextMenu }: PetCharacterProps) {
  return (
    <PetAnimationSVG
      mood={mood}
      animation={animation}
      size={size}
      config={config}
      direction={direction}
      onClick={onClick}
      onContextMenu={onContextMenu}
    />
  );
}

export type { PetCharacterProps };
