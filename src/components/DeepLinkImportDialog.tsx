import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { appHas } from "@/config/appSpecs";
import {
  DeepLinkImportRequest,
  PendingDeepLink,
  deeplinkApi,
} from "@/lib/api/deeplink";
import { toast } from "@/lib/toast";
import { reportFrontendError } from "@/lib/frontendLogger";
import { localizeDeeplinkError } from "@/utils/deeplinkError";

const DeepLinkImportModal = lazy(() =>
  import("./DeepLinkImportModal").then((m) => ({
    default: m.DeepLinkImportModal,
  })),
);

/**
 * 「导入后立即生效」开关的初始值：链接里的 `enabled` 只是建议，导入时以开关为准。
 *
 * 累加式应用（OpenCode、OpenClaw、Hermes、Pi）的开关决定写不写进应用配置，旧链接没写时
 * 一直是写进去的，初始值保持打开；切换式应用和提示词默认关闭。
 */
function initialActivation(request: DeepLinkImportRequest): boolean {
  if (
    request.resource === "provider" &&
    request.app &&
    appHas(request.app, "additive")
  ) {
    return request.enabled ?? true;
  }
  return request.enabled === true;
}

export function DeepLinkImportDialog() {
  const { t } = useTranslation();
  const [request, setRequest] = useState<DeepLinkImportRequest | null>(null);
  const [lastRequest, setLastRequest] = useState<DeepLinkImportRequest | null>(
    null,
  );
  const [isImporting, setIsImporting] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [activateAfterImport, setActivateAfterImport] = useState(false);

  if (request && request !== lastRequest) {
    setLastRequest(request);
  }

  // 退场期间保留 lastRequest 160ms，避免 DialogContent 120ms 退出动画被卸载截断
  useEffect(() => {
    if (isOpen && request) return;
    if (!lastRequest) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setLastRequest(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setLastRequest(null);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [isOpen, request, lastRequest]);
  // 当前显示的请求：导入是异步的，期间可能来了新链接把确认框换掉，
  // 导入结束时只在确认框仍显示这条请求时才关闭，否则新链接的确认框会被一起关掉
  const shownRequestRef = useRef<DeepLinkImportRequest | null>(null);
  const processPendingRef = useRef<(() => Promise<void>) | null>(null);
  // 门禁 ref：弹窗开启或导入期间不消费队列中的下一条，避免新链接顶掉当前确认框或提前 ack 丢条目
  const isOpenRef = useRef(false);
  const isImportingRef = useRef(false);
  const activeEntryIdRef = useRef<number | null>(null);

  // effect 只随挂载/卸载运行，不能依赖 t：启动时校正语言会换掉 t，effect 一重建，
  // 正在处理的链接就被丢下。翻译函数从 ref 读最新值。
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  // 已显示过的链接编号：同一条链接的重复通知只弹一次框
  const shownIdRef = useRef<number | null>(null);

  const finishActiveEntry = async () => {
    const id = activeEntryIdRef.current;
    activeEntryIdRef.current = null;
    shownRequestRef.current = null;
    setIsOpen(false);
    if (id !== null) {
      try {
        await deeplinkApi.ackPendingDeeplink(id);
      } catch (error) {
        console.error("Failed to ack pending deep link:", error);
      }
    }
    isOpenRef.current = false;
    void processPendingRef.current?.();
  };

  useEffect(() => {
    let disposed = false;
    // 串行处理：同一时间只有一次读取在进行，期间来的通知只记一笔，处理完再读一次。
    // 并发读取的话，迟到的旧结果会盖掉已经显示并清除的新链接，新链接就再也取不回来了
    let running = false;
    let rerun = false;

    // 返回值："opened" 打开了确认框（等确认或取消后再 ack），"handled" 已就地报错处理（可立即 ack），"aborted" 被卸载或门禁打断
    const showPending = async (
      pending: PendingDeepLink,
    ): Promise<"opened" | "handled" | "aborted"> => {
      if (pending.kind === "error") {
        if (disposed) return "aborted";
        reportFrontendError(
          "[DeepLink] Parse error",
          pending.error,
          pending.url,
        );
        toast.error(tRef.current("deeplink.parseError"), {
          description: localizeDeeplinkError(tRef.current, pending.error),
        });
        return "handled";
      }

      const incoming = pending.request;
      let next = incoming;
      // If config is present, merge it to get the complete configuration
      if (incoming.config) {
        try {
          next = await deeplinkApi.mergeDeeplinkConfig(incoming);
        } catch (error) {
          if (disposed) return "aborted";
          reportFrontendError("[DeepLink] Failed to merge config", error);
          toast.error(tRef.current("deeplink.configMergeError"), {
            description: localizeDeeplinkError(tRef.current, error),
          });
          return "handled";
        }
      }
      if (disposed || isOpenRef.current || isImportingRef.current) {
        return "aborted";
      }
      // 与请求一起初始化，避免弹窗先显示旧开关状态，再由 effect 更新。
      isOpenRef.current = true;
      setActivateAfterImport(initialActivation(next));
      shownRequestRef.current = next;
      setRequest(next);
      setIsOpen(true);
      return "opened";
    };

    // 读取不清除：若打开了确认框则等到确认/取消关窗时再 ack 并消费下一条，防止连续深链接覆盖丢失
    const processOnce = async () => {
      if (isOpenRef.current || isImportingRef.current) return;
      try {
        const entry = await deeplinkApi.peekPendingDeeplink();
        if (!entry || disposed || isOpenRef.current || isImportingRef.current) {
          return;
        }
        if (entry.id === shownIdRef.current) {
          // 显示过但上次确认没送达
          await deeplinkApi.ackPendingDeeplink(entry.id);
          rerun = true;
          return;
        }
        const outcome = await showPending(entry.link);
        if (outcome === "aborted") return;
        shownIdRef.current = entry.id;
        if (outcome === "handled") {
          await deeplinkApi.ackPendingDeeplink(entry.id);
          rerun = true;
          return;
        }
        activeEntryIdRef.current = entry.id;
      } catch (error) {
        console.error("Failed to process pending deep link:", error);
      }
    };

    const processPending = async () => {
      if (disposed) return;
      if (running) {
        rerun = true;
        return;
      }
      running = true;
      try {
        do {
          rerun = false;
          await processOnce();
        } while (rerun && !disposed);
      } finally {
        running = false;
      }
    };

    processPendingRef.current = processPending;
    const unlisten = listen("deeplink-pending", () => {
      void processPending();
    }).catch((error) => {
      console.error("Failed to listen deeplink-pending:", error);
      return () => {};
    });
    // 冷启动或窗口重建时，链接早于本组件挂载到达，挂载后主动读一次
    void unlisten
      .then(() => processPending())
      .catch((error) => {
        console.error("Failed to process pending deep link:", error);
      });

    return () => {
      disposed = true;
      processPendingRef.current = null;
      void unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, []);

  const handleCancel = () => {
    if (isImportingRef.current || isImporting) return;
    void finishActiveEntry();
  };

  const handleImportingChange = (next: boolean) => {
    isImportingRef.current = next;
    setIsImporting(next);
  };

  const activeRequest = (isOpen ? request : null) ?? lastRequest;

  return (
    <Dialog
      open={isOpen && !!request}
      onOpenChange={(open) => {
        if (!open && (isImportingRef.current || isImporting)) return;
        if (!open) {
          void finishActiveEntry();
          return;
        }
        isOpenRef.current = open;
        setIsOpen(open);
      }}
    >
      {activeRequest ? (
        <Suspense
          fallback={
            <DialogContent className="max-w-md" zIndex="top">
              <div
                data-testid="deeplink-import-loading"
                className="flex min-h-[160px] items-center justify-center text-fg-3"
              >
                <Loader2
                  aria-hidden="true"
                  className="h-5 w-5 motion-safe:animate-spin"
                />
              </div>
            </DialogContent>
          }
        >
          <DeepLinkImportModal
            request={activeRequest}
            activateAfterImport={activateAfterImport}
            onActivateAfterImportChange={setActivateAfterImport}
            isImporting={isImporting}
            onImportingChange={handleImportingChange}
            onImported={(imported) => {
              if (shownRequestRef.current === imported) {
                void finishActiveEntry();
              }
            }}
            onCancel={handleCancel}
          />
        </Suspense>
      ) : null}
    </Dialog>
  );
}
