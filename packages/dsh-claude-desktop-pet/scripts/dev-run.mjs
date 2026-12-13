/**
 * 本地调试：不经过 DSH，直接按宿主的方式拉起桌宠 Helper。
 * 用法：node scripts/dev-run.mjs
 */
import { __testing, apply } from '../lib/index.js';

const fakeCtx = {
  logger: console,
  effect(fn) {
    const dispose = fn();
    process.on('SIGINT', async () => {
      await dispose?.();
      process.exit(0);
    });
  },
};

apply(fakeCtx);
console.log('[dsh-claude-desktop-pet] data dir:', __testing.dataDir);
console.log('[dsh-claude-desktop-pet] app dir :', __testing.appDir);
