import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTauriEvent } from "@/hooks/useTauriEvent";
import { mcpGatewayApi } from "@/lib/api/relayMcp";
import { relayQueryKeys } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { McpConsentDialog } from "./McpConsentDialog";

/**
 * 监听 `luchikey://v1/mcp-authorize` 深链接事件，以及登录后取回启动阶段暂存的待授权链接，
 * 直接弹出 MCP 工具 OAuth 授权确认弹窗（不在路由层截断界面，也不将链接落盘）。
 */
export function McpDeepLinkDialog() {
  const { signedIn, status } = useRelayAccount();
  const userId = status?.user?.id ?? null;
  const queryClient = useQueryClient();
  const lastOwnerRef = useRef<number | null>(null);
  const [state, setState] = useState<{
    open: boolean;
    link: string | null;
    session: number;
  }>({ open: false, link: null, session: 0 });

  const pullPending = useCallback(async () => {
    if (!signedIn) return;
    try {
      const pending = await mcpGatewayApi.takePendingAuthLink();
      const trimmed = pending?.trim();
      if (!trimmed) return;
      setState((prev) => ({
        open: true,
        link: trimmed,
        session: prev.session + 1,
      }));
    } catch {
      // 单测环境或未注册命令时静默忽略
    }
  }, [signedIn]);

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
    if (!signedIn) return;
    void pullPending();
  }, [signedIn, userId, pullPending]);

  useTauriEvent("luchikey-mcp-authorize-link", () => {
    void pullPending();
  });

  if (!signedIn) return null;

  return (
    <McpConsentDialog
      key={state.session}
      open={state.open}
      initialLink={state.link}
      onOpenChange={(open) =>
        setState((prev) => ({ ...prev, open, link: open ? prev.link : null }))
      }
      onCompleted={() =>
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.mcpGrants,
        })
      }
    />
  );
}
