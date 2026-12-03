import { useTranslation } from "react-i18next";
import { Gift } from "lucide-react";
import { SheetHeader } from "@/components/luchikey/kit";
import type { GlobalPage } from "@/lib/navigation";

/** 抽奖页（占位，见 lottery/ 下的实现）。 */
export function LotteryPage({
  onNavigate,
}: {
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t } = useTranslation();
  void onNavigate;
  return (
    <SheetHeader
      icon={Gift}
      title={t("luchikey.lottery.title")}
      className="px-[30px] pt-6"
    />
  );
}
