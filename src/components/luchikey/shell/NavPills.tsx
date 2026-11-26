import { useTranslation } from "react-i18next";
import { ChartColumn, House, KeyRound, Tags, Wallet } from "lucide-react";
import type { BadgeTone, KitIcon } from "@/components/luchikey/kit";
import type { GlobalPage, View } from "@/lib/navigation";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useRelayKeys } from "../account/queries";
import { NavPill } from "./NavPill";

type ClientPage = "lkHome" | "lkKeys" | "lkWallet" | "usage" | "lkPrices";

const PAGES: readonly {
  page: ClientPage;
  labelKey: string;
  icon: KitIcon;
  tone: BadgeTone;
}[] = [
  {
    page: "lkHome",
    labelKey: "luchikey.nav.home",
    icon: House,
    tone: "navy",
  },
  {
    page: "lkKeys",
    labelKey: "luchikey.nav.keys",
    icon: KeyRound,
    tone: "blue",
  },
  {
    page: "lkWallet",
    labelKey: "luchikey.nav.wallet",
    icon: Wallet,
    tone: "green",
  },
  {
    page: "usage",
    labelKey: "luchikey.nav.usage",
    icon: ChartColumn,
    tone: "purple",
  },
  {
    page: "lkPrices",
    labelKey: "luchikey.nav.prices",
    icon: Tags,
    tone: "cyan",
  },
];

function isCurrentPage(view: View, page: ClientPage): boolean {
  // 旧的账号页并进了首页
  return view === page || (page === "lkHome" && view === "luchikeyAccount");
}

interface NavPillsProps {
  view: View;
  onSelectPage: (page: GlobalPage) => void;
}

/** 钱包栏的导航：首页、API Key（登录后带 Key 的把数）、钱包、用量。 */
export function NavPills({ view, onSelectPage }: NavPillsProps) {
  const { t } = useTranslation();
  const { signedIn } = useRelayAccount();
  const keys = useRelayKeys();
  const keyCount = signedIn ? keys.data?.length : undefined;

  return (
    <div className="mt-[var(--lk-pane-gap-nav)] flex shrink-0 flex-col gap-0.5">
      {PAGES.map(({ page, labelKey, icon, tone }) => {
        const count = page === "lkKeys" ? keyCount : undefined;
        return (
          <NavPill
            key={page}
            label={t(labelKey)}
            icon={icon}
            tone={tone}
            current={isCurrentPage(view, page)}
            count={count}
            hint={
              count === undefined
                ? undefined
                : t("luchikey.nav.keysCount", { n: count })
            }
            onClick={() => onSelectPage(page)}
          />
        );
      })}
    </div>
  );
}
