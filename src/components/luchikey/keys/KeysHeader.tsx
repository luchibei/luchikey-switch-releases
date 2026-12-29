import { useTranslation } from "react-i18next";
import { KeyRound, Plus, RefreshCw } from "lucide-react";
import { PillButton, SheetHeader } from "@/components/luchikey/kit";
import { HelpTip } from "@/components/ui/help-tip";

interface KeysHeaderProps {
  signedIn: boolean;
  /** 标题下的计数「2 张 Key · 1 张可用」；还没有 Key 时不给 */
  summary?: string;
  /** 列表正在刷新（「刷新」转圈） */
  refreshing: boolean;
  /** 分组列表到了才能新建 */
  canCreate: boolean;
  onRefresh: () => void;
  onCreate: () => void;
}

/**
 * 白纸页头：蓝色钥匙图标 + API Key + 计数；登录后右边是「刷新」和藏青的「新建 Key」。
 * 「Key 只在这台电脑上用于配置工具……」收进计数后面的「?」说明卡，不在列表上面占一行。
 */
export function KeysHeader({
  signedIn,
  summary,
  refreshing,
  canCreate,
  onRefresh,
  onCreate,
}: KeysHeaderProps) {
  const { t } = useTranslation();
  return (
    <SheetHeader
      className="px-[30px] pt-6"
      icon={KeyRound}
      tone="blue"
      title={t("luchikey.keys.title")}
      subtitle={
        signedIn ? (
          <span className="inline-flex max-w-full items-center gap-1">
            {summary && (
              <span
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="truncate"
              >
                {summary}
              </span>
            )}
            <HelpTip title={t("luchikey.keyTools.noticeTitle")} side="bottom">
              {t("luchikey.keys.subtitle")}
            </HelpTip>
          </span>
        ) : undefined
      }
      actions={
        signedIn ? (
          <>
            <PillButton
              variant="muted"
              icon={RefreshCw}
              loading={refreshing}
              onClick={onRefresh}
            >
              {t("luchikey.keys.refresh")}
            </PillButton>
            <PillButton icon={Plus} disabled={!canCreate} onClick={onCreate}>
              {t("luchikey.keys.create")}
            </PillButton>
          </>
        ) : undefined
      }
    />
  );
}
