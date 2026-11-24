import { useTranslation } from "react-i18next";
import { KeyRound, Plus, RefreshCw } from "lucide-react";
import { PillButton, SheetHeader } from "@/components/luchikey/kit";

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

/** 白纸页头：蓝色钥匙图标 + API Key + 计数；登录后右边是「刷新」和藏青的「新建 Key」。 */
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
      subtitle={summary}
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
