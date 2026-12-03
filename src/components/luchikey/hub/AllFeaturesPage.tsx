import { useTranslation } from "react-i18next";
import { LayoutGrid } from "lucide-react";
import { SheetHeader } from "@/components/luchikey/kit";
import type { GlobalPage } from "@/lib/navigation";

/** 全部功能：网页控制台的每一项在应用里的入口（占位，见 hub/ 下的实现）。 */
export function AllFeaturesPage({
  onNavigate,
}: {
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t } = useTranslation();
  void onNavigate;
  return (
    <SheetHeader
      icon={LayoutGrid}
      title={t("luchikey.hub.title")}
      className="px-[30px] pt-6"
    />
  );
}
