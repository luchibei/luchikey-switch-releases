const SHOP_VISIT_KEY = "luchikey-shop-visit";
const SHOP_VISIT_TTL_MS = 2 * 60 * 60 * 1000;

let memoryVisitAt: number | null = null;

function readStoredVisit(): number | null {
  try {
    const raw = sessionStorage.getItem(SHOP_VISIT_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function markShopVisit(now: number): void {
  memoryVisitAt = now;
  try {
    sessionStorage.setItem(SHOP_VISIT_KEY, String(now));
  } catch {
    // sessionStorage 不可用时只保留内存态
  }
}

export function clearShopVisit(): void {
  memoryVisitAt = null;
  try {
    sessionStorage.removeItem(SHOP_VISIT_KEY);
  } catch {
    // 忽略存储异常
  }
}

/** 距打开商店不超过 2 小时则返回 true，过期后顺便清掉记录 */
export function takeShopReturn(now: number): boolean {
  const at = memoryVisitAt ?? readStoredVisit();
  if (at === null) return false;
  if (now - at > SHOP_VISIT_TTL_MS || now < at) {
    clearShopVisit();
    return false;
  }
  return true;
}
