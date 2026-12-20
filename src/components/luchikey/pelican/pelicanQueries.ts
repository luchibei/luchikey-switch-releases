import { useQuery } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import { pelicanApi } from "@/lib/api/relayPelican";
import {
  preparePelicanArtworkAsync,
  type PelicanArtwork,
} from "@/lib/luchikey/pelicanHtml";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../account/queries";
import { pelicanBodyGate } from "./pelicanGate";

/** 作品快照不会变；不看的作品 5 分钟后从内存里清掉（正文可能有几 MB） */
const ITEM_GC_MS = 5 * 60_000;

/** 没开放、没登录、会话失效这类错误重试也没用 */
function shouldRetryPelican(failureCount: number, error: unknown): boolean {
  if (
    isRelayError(error) &&
    (error.status === 403 ||
      error.status === 404 ||
      error.kind === "forbidden" ||
      error.kind === "notFound" ||
      error.kind === "notSignedIn" ||
      error.kind === "sessionExpired" ||
      error.kind === "accountDisabled")
  ) {
    return false;
  }
  return retryTransient(failureCount, error);
}

/** 鹈鹕测智作品列表（只有元数据）；服务状态页的摘要和作品页共用 */
export function usePelicanList(enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.pelicanList,
    queryFn: () => pelicanApi.list(),
    enabled: signedIn && enabled,
    staleTime: 5 * 60_000,
    retry: shouldRetryPelican,
  });
}

/** 作品已过期或被移除：展示关了或超出保留范围（404 PELICAN_SHOWCASE_ITEM_NOT_FOUND） */
export function isPelicanItemGone(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.reason === "PELICAN_SHOWCASE_ITEM_NOT_FOUND" ||
      error.kind === "notFound" ||
      error.status === 404)
  );
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
}

/**
 * 一个作品：拉正文（经过最多 4 个同时的闸），拿到马上处理成静态文档（每遍之间让出主线程）。缓存里只放处理结果，
 * 不放原文。键以 `luchikey-relay` 开头，退出、换号时一起清掉。
 */
export function usePelicanItem(id: number, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery<PelicanArtwork>({
    queryKey: relayQueryKeys.pelicanItem(id),
    queryFn: ({ signal }) =>
      pelicanBodyGate.run(async () => {
        throwIfAborted(signal);
        const item = await pelicanApi.item(id);
        throwIfAborted(signal);
        return preparePelicanArtworkAsync(item.responseText);
      }, signal),
    enabled: signedIn && enabled,
    staleTime: Infinity,
    gcTime: ITEM_GC_MS,
    retry: shouldRetryPelican,
  });
}
