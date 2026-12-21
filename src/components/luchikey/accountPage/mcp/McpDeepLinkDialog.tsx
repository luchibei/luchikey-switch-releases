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
import { mcpGatewayApi } from "@/lib/api/relayMcp";
import { toast } from "@/lib/toast";
import { relayQueryKeys } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";

const McpConsentDialog = lazy(() =>
  import("./McpConsentDialog").then((m) => ({ default: m.McpConsentDialog })),
);

/**
 * 监听 `luchikey://v1/mcp-authorize` 深链接事件，以及登录后取回启动阶段暂存的待授权链接，
 * 直接弹出 MCP 工具 OAuth 授权确认弹窗（不在路由层截断界面，也不将链接落盘）。
 */
export function McpDeepLinkDialog() {
  const { t } = useTranslation();
  const { signedIn, loginOpen, loading, status, openLogin } = useRelayAccount();
  const userId = status?.user?.id ?? null;
  const queryClient = useQueryClient();
  const lastOwnerRef = useRef<number | null>(null);
  const promptedPendingRef = useRef(false);
  const [state, setState] = useState<{
    open: boolean;
    link: string | null;
    session: number;
  }>({ open: false, link: null, session: 0 });
  const [everOpened, setEverOpened] = useState(false);
  if (state.open && signedIn && !everOpened) {
    setEverOpened(true);
  }

  const pullPending = useCallback(async () => {
    if (!signedIn || loginOpen) return;
    try {
      const pending = await mcpGatewayApi.takePendingAuthLink();
      const trimmed = pending?.trim();
      if (!trimmed) return;
      promptedPendingRef.current = false;
      setState((prev) => ({
        open: true,
        link: trimmed,
        session: prev.session + 1,
      }));
    } catch {
      // 单测环境或未注册命令时静默忽略
    }
  }, [signedIn, loginOpen]);

  useEffect(() => {
    const ownerChanged = lastOwnerRef.current !== (signedIn ? userId : null);
    lastOwnerRef.current = signedIn ? userId : null;
    if (!signedIn || ownerChanged) {
      setState((prev) =>
        prev.open || prev.link !== null
          ? { open: false, link: null, session: prev.session + 1 }
          : prev,
      );
    }
    if (signedIn && !loginOpen) {
      void pullPending();
      return;
    }
    // 冷启动带着 mcp-authorize 深链接启动且处于「先不登录」/未登录状态时，提示并拉起登录页（不提前消费队列）
    if (!loading && !signedIn && !promptedPendingRef.current) {
      let active = true;
      void mcpGatewayApi
        .hasPendingAuthLink()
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
  }, [signedIn, loginOpen, loading, userId, pullPending, openLogin, t]);

  useTauriEvent("luchikey-mcp-authorize-link", () => {
    if (signedIn && !loginOpen) {
      void pullPending();
      return;
    }
    if (!signedIn) {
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
        onOpenChange={(open) =>
          setState((prev) => ({
            ...prev,
            open,
            link: open ? prev.link : null,
          }))
        }
        onCompleted={() =>
          void queryClient.invalidateQueries({
            queryKey: relayQueryKeys.mcpGrants,
          })
        }
      />
    </Suspense>
  );
}
