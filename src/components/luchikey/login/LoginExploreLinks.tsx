import { useTranslation } from "react-i18next";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { useRelayAccountActions } from "../account/RelayAccountProvider";
import { useGatewaySettings } from "../account/queries";
import { navigateInApp } from "../appNavigation";
import { useOpenRelayConsole } from "../useOpenRelayConsole";

interface LoginExploreLinksProps {
  disabled?: boolean;
}

/** 登录页品牌区底部「先了解一下」：匿名模型广场与使用教程 */
export function LoginExploreLinks({
  disabled = false,
}: LoginExploreLinksProps) {
  const { t } = useTranslation();
  const { closeLogin, skipLogin } = useRelayAccountActions();
  const settings = useGatewaySettings(true).data;
  const openConsole = useOpenRelayConsole();

  const showPublicPrices =
    settings?.modelPlazaEnabled === true &&
    settings.modelPlazaRequireAuth !== true;

  const openPrices = () => {
    (closeLogin ?? skipLogin)();
    navigateInApp("lkPrices");
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.auth.explore.title")}
      </span>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {showPublicPrices && (
          <PillButton
            type="button"
            variant="link"
            size="sm"
            trailingIcon={ArrowRight}
            disabled={disabled}
            className="-ms-2 h-auto px-2 py-0.5 text-[12.5px]"
            onClick={openPrices}
          >
            {t("luchikey.auth.explore.prices")}
          </PillButton>
        )}
        <PillButton
          type="button"
          variant="link"
          size="sm"
          trailingIcon={ArrowUpRight}
          disabled={disabled}
          className="-ms-2 h-auto px-2 py-0.5 text-[12.5px]"
          onClick={() => void openConsole("tutorial")}
        >
          {t("luchikey.auth.explore.tutorial")}
        </PillButton>
      </div>
    </div>
  );
}
