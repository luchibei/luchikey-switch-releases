import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useTauriEvent } from "@/hooks/useTauriEvent";
import { toast } from "@/lib/toast";
import { lazyModule, relayQueryKeys } from "../../account/queries";
import {
  useRelayAccount,
  useRelayTransientState,
} from "../../account/RelayAccountProvider";

const loadMcpGatewayApi = lazyModule(() => import("@/lib/api/relayMcp"));

const McpConsentDialog = lazy(() =>
  import("./McpConsentDialog").then((m) => ({ default: m.McpConsentDialog })),
);

/**
 * 监听 `luchikey://v1/mcp-authorize` 深链接事件，以及登录后取回启动阶段暂存的待授权链接，
 * 直接弹出 MCP 工具 OAuth 授权确认弹窗（不在路由层截断界面，也不将链接落盘）。
 */
export function McpDeepLinkDialog() {
  const { t } = useTranslation();
  const { signedIn, loading, status, openLogin } = useRelayAccount();
  const { loginOpen } = useRelayTransientState();
  const userId = status?.user?.id ?? null;
  const queryClient = useQueryClient();
  const lastOwnerRef = useRef<number | null>(null);
  const ownerEpochRef = useRef(0);
  const isOpenRef = useRef(false);
  const pullingRef = useRef(false);
  const pendingQueuedRef = useRef(false);
  const promptedPendingRef = useRef(false);
  const [state, setState] = useState<{
    open: boolean;
    link: string | null;
    session: number;
  }>({ open: false, link: null, session: 0 });
  isOpenRef.current = state.open;
  const [everOpened, setEverOpened] = useState(false);
  if (state.open && signedIn && !everOpened) {
    setEverOpened(true);
  }

  const pullPending = useCallback(async () => {
    if (!signedIn || loginOpen || isOpenRef.current) return;
    if (pullingRef.current) {
      pendingQueuedRef.current = true;
      return;
    }
    pullingRef.current = true;
    const epoch = ownerEpochRef.current;
    try {
      do {
        pendingQueuedRef.current = false;
        const { mcpGatewayApi } = await loadMcpGatewayApi();
        const pending = await mcpGatewayApi.takePendingAuthLink();
        if (epoch !== ownerEpochRef.current || isOpenRef.current) return;
        const trimmed = pending?.trim();
        if (!trimmed) continue;
        promptedPendingRef.current = false;
        isOpenRef.current = true;
        setState((prev) => ({
          open: true,
          link: trimmed,
          session: prev.session + 1,
        }));
        return;
      } while (
        pendingQueuedRef.current &&
        epoch === ownerEpochRef.current &&
        !isOpenRef.current
      );
    } catch {
      // 单测环境或未注册命令时静默忽略
    } finally {
      pullingRef.current = false;
    }
  }, [signedIn, loginOpen]);

  useEffect(() => {
    const ownerChanged = lastOwnerRef.current !== (signedIn ? userId : null);
    lastOwnerRef.current = signedIn ? userId : null;
    if (!signedIn || ownerChanged) {
      ownerEpochRef.current += 1;
      isOpenRef.current = false;
      pendingQueuedRef.current = false;
      setState((prev) =>
        prev.open || prev.link !== null
          ? { open: false, link: null, session: prev.session + 1 }
          : prev,
      );
    }
    if (signedIn && !loginOpen) {
      if (!state.open || ownerChanged) {
        void pullPending();
      }
      return;
    }
    // 冷启动带着 mcp-authorize 深链接启动且处于「先不登录」/未登录状态时，提示并拉起登录页（不提前消费队列）
    if (!loading && !signedIn && !promptedPendingRef.current) {
      let active = true;
      void loadMcpGatewayApi()
        .then(({ mcpGatewayApi }) => mcpGatewayApi.hasPendingAuthLink())
        .then((hasPending) => {
          if (!active || !hasPending || promptedPendingRef.current) return;
          promptedPendingRef.current = true;
          if (!loginOpen) openLogin();
          toast.info(t("luchikey.mcp.signInToAuthorize"));
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }
  }, [
    signedIn,
    loginOpen,
    loading,
    userId,
    state.open,
    pullPending,
    openLogin,
    t,
  ]);

  useTauriEvent("luchikey-mcp-authorize-link", () => {
    if (signedIn && !loginOpen) {
      if (!isOpenRef.current) {
        void pullPending();
      }
      return;
    }
    if (!loading && !signedIn) {
      promptedPendingRef.current = true;
      openLogin();
      toast.info(t("luchikey.mcp.signInToAuthorize"));
    }
  });

  if (!signedIn) return null;
  if (!state.open && !everOpened) return null;

  return (
    <Suspense fallback={null}>
      <McpConsentDialog
        key={state.session}
        open={state.open}
        initialLink={state.link}
        onOpenChange={(open) => {
          isOpenRef.current = open;
          setState((prev) => ({
            ...prev,
            open,
            link: open ? prev.link : null,
          }));
        }}
        onCompleted={() =>
          void queryClient.invalidateQueries({
            queryKey: relayQueryKeys.mcpGrants,
          })
        }
      />
    </Suspense>
  );
}
