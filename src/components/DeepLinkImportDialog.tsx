import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/components/ui/dialog";
import { appHas } from "@/config/appSpecs";
import {
  DeepLinkImportRequest,
  PendingDeepLink,
  deeplinkApi,
} from "@/lib/api/deeplink";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";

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
  // Antigravity 的卡没有「启用」，只导入（后端同样忽略 enabled）
  if (request.resource === "provider" && request.app === "agy") return false;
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
  const [isImporting, setIsImporting] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [activateAfterImport, setActivateAfterImport] = useState(false);
  // 当前显示的请求：导入是异步的，期间可能来了新链接把确认框换掉，
  // 导入结束时只在确认框仍显示这条请求时才关闭，否则新链接的确认框会被一起关掉
  const shownRequestRef = useRef<DeepLinkImportRequest | null>(null);
  const processPendingRef = useRef<(() => Promise<void>) | null>(null);

  // effect 只随挂载/卸载运行，不能依赖 t：启动时校正语言会换掉 t，effect 一重建，
  // 正在处理的链接就被丢下。翻译函数从 ref 读最新值。
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  // 已显示过的链接编号：同一条链接的重复通知只弹一次框
  const shownIdRef = useRef<number | null>(null);

  useEffect(() => {
    let disposed = false;
    // 串行处理：同一时间只有一次读取在进行，期间来的通知只记一笔，处理完再读一次。
    // 并发读取的话，迟到的旧结果会盖掉已经显示并清除的新链接，新链接就再也取不回来了
    let running = false;
    let rerun = false;

    // 返回是否真的显示了；被卸载打断时返回 false，链接留在后端等下次读取
    const showPending = async (pending: PendingDeepLink): Promise<boolean> => {
      if (pending.kind === "error") {
        if (disposed) return false;
        console.error("Deep link error:", pending);
        toast.error(tRef.current("deeplink.parseError"), {
          description: pending.error,
        });
        return true;
      }

      const incoming = pending.request;
      let next = incoming;
      // If config is present, merge it to get the complete configuration
      if (incoming.config) {
        try {
          next = await deeplinkApi.mergeDeeplinkConfig(incoming);
        } catch (error) {
          if (disposed) return false;
          console.error("Failed to merge config:", error);
          toast.error(tRef.current("deeplink.configMergeError"), {
            description: extractErrorMessage(error),
          });
          return true;
        }
      }
      if (disposed) return false;
      // 与请求一起初始化，避免弹窗先显示旧开关状态，再由 effect 更新。
      setActivateAfterImport(initialActivation(next));
      shownRequestRef.current = next;
      setRequest(next);
      setIsOpen(true);
      return true;
    };

    // 读取不清除，显示之后才按编号确认清除：读到后、显示前被打断，链接也不会丢
    const processOnce = async () => {
      try {
        const entry = await deeplinkApi.peekPendingDeeplink();
        if (!entry || disposed) return;
        if (entry.id === shownIdRef.current) {
          // 显示过但上次确认没送达
          await deeplinkApi.ackPendingDeeplink(entry.id);
          return;
        }
        if (!(await showPending(entry.link))) return;
        shownIdRef.current = entry.id;
        // 处理期间若来了新链接，后端编号已变，这次确认不会清掉它，下一轮读取会显示它
        await deeplinkApi.ackPendingDeeplink(entry.id);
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
    if (isImporting) return;
    setIsOpen(false);
    void processPendingRef.current?.();
  };

  return (
    <Dialog
      open={isOpen && !!request}
      onOpenChange={(open) => {
        if (!open && isImporting) return;
        setIsOpen(open);
        if (!open) void processPendingRef.current?.();
      }}
    >
      {isOpen && request ? (
        <Suspense fallback={null}>
          <DeepLinkImportModal
            request={request}
            activateAfterImport={activateAfterImport}
            onActivateAfterImportChange={setActivateAfterImport}
            isImporting={isImporting}
            onImportingChange={setIsImporting}
            onImported={(imported) => {
              if (shownRequestRef.current === imported) {
                setIsOpen(false);
                void processPendingRef.current?.();
              }
            }}
            onCancel={handleCancel}
          />
        </Suspense>
      ) : null}
    </Dialog>
  );
}
