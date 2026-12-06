import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  ChartColumn,
  House,
  KeyRound,
  LayoutGrid,
  Tags,
  Wallet,
} from "lucide-react";
import type { BadgeTone, KitIcon } from "@/components/luchikey/kit";
import type { GlobalPage, View } from "@/lib/navigation";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useRelayKeys } from "../account/queries";
import { useLotteryDrawsAvailable } from "../lottery/lotteryBadge";
import { NavPill } from "./NavPill";

type ClientPage =
  | "lkHome"
  | "lkKeys"
  | "lkWallet"
  | "usage"
  | "lkPrices"
  | "lkAll";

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
  {
    // 网页控制台的每一项在应用里的入口（Ctrl+6）
    page: "lkAll",
    labelKey: "luchikey.hub.navLabel",
    icon: LayoutGrid,
    tone: "slate",
  },
];

export const SHELL_HOTKEY_PAGES: readonly GlobalPage[] = PAGES.map(
  (p) => p.page,
);

const HUB_CHILD_VIEWS: readonly View[] = [
  "lkStatus",
  "lkAccount",
  "lkLottery",
  "lkPelican",
];

function isCurrentPage(view: View, page: ClientPage): boolean {
  // 旧的账号页并进了首页
  return view === page || (page === "lkHome" && view === "luchikeyAccount");
}

/** 胶囊的补充说明：Key 的把数，或还有几次抽奖机会 */
function pillHint(
  t: TFunction,
  count: number | undefined,
  draws: number,
): string | undefined {
  if (count !== undefined) return t("luchikey.nav.keysCount", { n: count });
  if (draws > 0) return t("luchikey.hub.drawsAvailable", { n: draws });
  return undefined;
}

interface NavPillsProps {
  view: View;
  onSelectPage: (page: GlobalPage) => void;
}

/**
 * 钱包栏的导航：首页、API Key（登录后带 Key 的把数）、钱包、用量、模型价格、全部功能
 * （还有抽奖机会时带个小绿点）。
 */
export function NavPills({ view, onSelectPage }: NavPillsProps) {
  const { t } = useTranslation();
  const { signedIn } = useRelayAccount();
  const keys = useRelayKeys();
  const keyCount = signedIn ? keys.data?.length : undefined;
  const draws = useLotteryDrawsAvailable();
  const drawsDot = signedIn && draws > 0;

  return (
    <div className="mt-[var(--lk-pane-gap-nav)] flex shrink-0 flex-col gap-0.5">
      {PAGES.map(({ page, labelKey, icon, tone }, index) => {
        const count = page === "lkKeys" ? keyCount : undefined;
        const showDraws = page === "lkAll" && drawsDot;
        const here = isCurrentPage(view, page);
        const parent =
          !here && page === "lkAll" && HUB_CHILD_VIEWS.includes(view);
        return (
          <NavPill
            key={page}
            label={t(labelKey)}
            icon={icon}
            tone={tone}
            current={here || parent}
            parentOfCurrent={parent}
            shortcut={String(index + 1)}
            count={count}
            draws={showDraws ? draws : undefined}
            hint={pillHint(t, count, showDraws ? draws : 0)}
            onClick={() => onSelectPage(page)}
          />
        );
      })}
    </div>
  );
}
