import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, KeyRound, Wallet } from "lucide-react";
import {
  MemberCard,
  RoundBadge,
  type BadgeTone,
  type KeyTone,
  type KitIcon,
} from "@/components/luchikey/kit";

/** 三条卖点：图标底的颜色和钱包栏导航一致（钱包绿、Key 蓝），切换用中转站的青色 */
const SELLING_POINTS: ReadonlyArray<{
  textKey: string;
  icon: KitIcon;
  tone: BadgeTone;
}> = [
  { textKey: "luchikey.login.point1", icon: Wallet, tone: "green" },
  { textKey: "luchikey.login.point2", icon: KeyRound, tone: "blue" },
  { textKey: "luchikey.login.point3", icon: ArrowLeftRight, tone: "cyan" },
];

/**
 * 会员卡后面露出的两张 Key 卡边（照钱包栏的样子，放大一档）。先画的在最后面：
 * 越往后收得越窄、往下多露一截。
 */
const PEEK_EDGES: ReadonlyArray<{
  tone: KeyTone;
  inset: number;
  top: number;
  radius: number;
}> = [
  { tone: "gemini", inset: 28, top: 28, radius: 20 },
  { tone: "claude", inset: 14, top: 14, radius: 22 },
];
/** 每张卡边比前一张多露出的高度（px） */
const PEEK_STEP = 9;

/**
 * 登录页左边的品牌区：铺在窗口底色上，一张没登录的大会员卡（卡上写口号，不放假余额）
 * 加三条卖点。窄窗口（< 768px，比如缩放到 125% 的小窗口）不显示，把位置让给登录表单。
 */
import { LoginExploreLinks } from "./LoginExploreLinks";

export function LoginBrandPanel({ disabled = false }: { disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <section className="sticky top-0 hidden min-h-[calc(100vh-68px)] max-h-[calc(100vh-68px)] min-w-0 flex-[0_1_400px] flex-col justify-center gap-6 self-start overflow-y-auto px-6 py-4 md:flex [@media(max-height:740px)]:gap-3.5 [@media(max-height:740px)]:py-2">
      <CardWithKeyEdges>
        <MemberCard
          variant="large"
          signedIn={false}
          balance=""
          signedOutText={t("luchikey.login.tagline")}
        />
      </CardWithKeyEdges>
      <ul className="flex flex-col gap-3 [@media(max-height:740px)]:gap-2">
        {SELLING_POINTS.map(({ textKey, icon, tone }) => (
          <li key={textKey} className="flex items-center gap-3">
            <RoundBadge tone={tone} size={36} icon={icon} />
            <span className="min-w-0 text-[13.5px] font-semibold leading-5 text-[var(--lk-ink-2)]">
              {t(textKey)}
            </span>
          </li>
        ))}
      </ul>
      <LoginExploreLinks disabled={disabled} />
    </section>
  );
}

/** 会员卡和它后面露出的卡边（纯装饰）。会员卡自己带 relative，画在卡边上面。 */
function CardWithKeyEdges({ children }: { children: ReactNode }) {
  return (
    <div
      className="relative w-full max-w-[380px]"
      style={{ paddingBottom: PEEK_STEP * PEEK_EDGES.length }}
    >
      {PEEK_EDGES.map(({ tone, inset, top, radius }, index) => (
        <span
          key={tone}
          aria-hidden="true"
          data-tone={tone}
          className="lk-peek pointer-events-none absolute"
          style={{
            left: inset,
            right: inset,
            top,
            bottom: PEEK_STEP * index,
            borderRadius: radius,
          }}
        />
      ))}
      {children}
    </div>
  );
}
