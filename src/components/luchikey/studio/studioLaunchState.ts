import type { StudioTarget } from "@/lib/api/relayStudio";

export const STUDIO_LAUNCH_COOLDOWN_MS = 2000;

let launchEpoch = 0;
let openingTargets: Record<StudioTarget, boolean> = {
  image: false,
  chat: false,
};
const lastOpenedAt: Record<StudioTarget, number> = {
  image: 0,
  chat: 0,
};
const listeners = new Set<() => void>();

export function getStudioLaunchEpoch(): number {
  return launchEpoch;
}

export function isStudioTargetOpening(target: StudioTarget): boolean {
  return openingTargets[target];
}

export function isStudioTargetInCooldown(
  target: StudioTarget,
  now = Date.now(),
): boolean {
  return now - lastOpenedAt[target] < STUDIO_LAUNCH_COOLDOWN_MS;
}

export function markStudioTargetOpened(
  target: StudioTarget,
  now = Date.now(),
): void {
  lastOpenedAt[target] = now;
}

export function setTargetOpening(target: StudioTarget, opening: boolean): void {
  if (openingTargets[target] === opening) return;
  openingTargets = { ...openingTargets, [target]: opening };
  listeners.forEach((listener) => listener());
}

export function subscribeOpening(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOpeningSnapshot(): Record<StudioTarget, boolean> {
  return openingTargets;
}

/** 测试隔离 / 切号重置：递增代次使在途换票回调失效并清空防抖状态 */
export function resetStudioLaunchState(): void {
  launchEpoch += 1;
  openingTargets = { image: false, chat: false };
  lastOpenedAt.image = 0;
  lastOpenedAt.chat = 0;
  listeners.forEach((listener) => listener());
}
