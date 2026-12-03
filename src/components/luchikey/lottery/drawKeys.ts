/**
 * 还没确认结果的抽奖的幂等键：断网、超时时记下，「重试」用同一个键，网关回原来那一次
 * （不会多扣一次）。按「账号:奖池」分开记；放在模块里，切到别的页再回来也还在
 * （重启应用后没有了：那时奖池的次数、中奖记录已经是网关的准数）。
 */
const pendingKeys = new Map<string, string>();

function slot(scope: string, poolId: number): string {
  return `${scope}:${poolId}`;
}

/** 这个奖池有没有待确认的抽奖 */
export function hasPendingDrawKey(scope: string, poolId: number): boolean {
  return pendingKeys.has(slot(scope, poolId));
}

/** 这次抽奖用的键：有待确认的就用它（重试），没有就新生成一个 */
export function drawKeyFor(scope: string, poolId: number): string {
  return pendingKeys.get(slot(scope, poolId)) ?? crypto.randomUUID();
}

/** 结果没确认（断网、超时）：记下键，重试时再用 */
export function keepDrawKey(scope: string, poolId: number, key: string): void {
  pendingKeys.set(slot(scope, poolId), key);
}

/** 结果确认了（抽到了，或网关明确拒绝了）：下一次抽奖换新键 */
export function dropDrawKey(scope: string, poolId: number): void {
  pendingKeys.delete(slot(scope, poolId));
}

/** 测试用：清掉所有记下的键 */
export function resetDrawKeys(): void {
  pendingKeys.clear();
}
