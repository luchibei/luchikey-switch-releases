import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Gift, LogIn, RefreshCw, RotateCw } from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  RoundBadge,
  SheetHeader,
} from "@/components/luchikey/kit";
import type {
  LotteryDraw,
  LotteryPool,
  LotteryPrize,
} from "@/lib/api/relayLottery";
import type { GlobalPage } from "@/lib/navigation";
import {
  useRelayAccount,
  useRelayAccountActions,
} from "../account/RelayAccountProvider";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { refreshPaymentSwitches } from "../wallet/payment/paymentSwitches";
import { useTopUpState } from "../wallet/payment/useTopUpState";
import { DrawResultDialog } from "./DrawResultDialog";
import { LotteryRecords } from "./LotteryRecords";
import { PoolCard } from "./PoolCard";
import {
  lotteryQueryKeys,
  useLotteryEnabled,
  useLotteryPools,
} from "./lotteryQueries";
import { lotteryErrorMessage } from "./lotteryText";
import { useLotteryDraw } from "./useLotteryDraw";
import { usePoolIntent } from "./usePoolIntent";

/**
 * 抽奖（原生，和网页控制台的「幸运抽奖」一样）：每个奖池一张卡（怎么得到次数、还能抽几次、
 * 奖品和概率、邀请链接），抽到的结果弹窗显示；下面是中奖记录。
 * 页头固定，下面的内容自己滚动；留白和首页、钱包一致。
 */
export function LotteryPage({
  onNavigate,
}: {
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t } = useTranslation();
  const { signedIn, loading } = useRelayAccount();
  const { enabled, settled } = useLotteryEnabled();
  const pools = useLotteryPools(enabled);
  const queryClient = useQueryClient();
  // 从别处跳来定位奖池：没登录、抽奖没开时忽略
  const highlighted = usePoolIntent(
    enabled ? pools.data : undefined,
    (!signedIn && !loading) || (settled && !enabled),
  );

  return (
    <>
      <SheetHeader
        className="px-[30px] pt-6"
        icon={Gift}
        tone="amber"
        title={t("luchikey.lottery.title")}
        subtitle={t("luchikey.lottery.subtitle")}
        actions={
          enabled ? (
            <PillButton
              variant="muted"
              icon={RefreshCw}
              loading={pools.isFetching}
              onClick={() => {
                void queryClient.invalidateQueries({
                  queryKey: lotteryQueryKeys.all,
                });
                // 奖池卡片的「去充值」看支付开关：网关重新打开支付后马上回来
                refreshPaymentSwitches(queryClient);
              }}
            >
              {t("luchikey.lottery.refresh")}
            </PillButton>
          ) : undefined
        }
      />
      <div
        id="main-content"
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-[26px] pb-6 pe-[22px] ps-[30px] pt-[22px]">
          {!signedIn && !loading && <SignedOutState />}
          {signedIn && !settled && <PoolsSkeleton />}
          {signedIn && settled && !enabled && (
            <>
              <EmptyState
                title={t("luchikey.lottery.disabledTitle")}
                body={t("luchikey.lottery.disabledBody")}
                action={<AllFeaturesButton onNavigate={onNavigate} />}
              />
              <RecordsOnly />
            </>
          )}
          {enabled && (
            <LotteryBody
              pools={pools}
              highlighted={highlighted}
              onNavigate={onNavigate}
            />
          )}
        </div>
      </div>
    </>
  );
}

type PoolsQuery = ReturnType<typeof useLotteryPools>;

/** 抽奖开着：奖池（取不到说原因、没有说暂无）、中奖记录、结果弹窗 */
function LotteryBody({
  pools,
  highlighted,
  onNavigate,
}: {
  pools: PoolsQuery;
  highlighted: number | null;
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t } = useTranslation();
  const { openTopUp } = usePaymentCenter();
  // 充值关了：奖池卡片不放「去充值」
  const topUp = useTopUpState() === "available" ? openTopUp : undefined;
  const drawing = useLotteryDraw();
  const [viewing, setViewing] = useState<LotteryDraw | null>(null);
  const list = pools.data ?? [];
  // 揭晓动画按这个奖池的奖品排卡片
  const resultPoolId = drawing.result?.draws[0]?.poolId;
  const resultPrizes =
    resultPoolId === undefined || drawing.result?.animate === false
      ? undefined
      : (list.find((pool) => pool.id === resultPoolId)?.prizes ?? NO_PRIZES);

  let poolsView: ReactNode;
  if (pools.isError && !pools.data) {
    poolsView = <LoadFailed pools={pools} />;
  } else if (!pools.data) {
    poolsView = <PoolsSkeleton />;
  } else if (list.length === 0) {
    poolsView = (
      <EmptyState
        title={t("luchikey.lottery.emptyTitle")}
        body={t("luchikey.lottery.emptyBody")}
        action={<AllFeaturesButton onNavigate={onNavigate} />}
      />
    );
  } else {
    poolsView = (
      <div className="flex flex-col gap-3">
        {pools.isError && <LoadFailed pools={pools} />}
        {list.map((pool) => (
          <PoolCard
            key={pool.id}
            pool={pool}
            userId={drawing.userId}
            progress={
              drawing.progress?.poolId === pool.id ? drawing.progress : null
            }
            busy={drawing.progress !== null}
            failure={
              drawing.failure?.poolId === pool.id ? drawing.failure : null
            }
            onDraw={(count) => void drawing.draw(pool.id, count)}
            onQueryPending={() => void drawing.queryPending(pool.id)}
            onContinueRemaining={() => void drawing.continueRemaining(pool.id)}
            onViewConfirmed={() => drawing.viewConfirmed(pool.id)}
            onDiscardPending={() => drawing.discardPending(pool.id)}
            onTopUp={topUp}
            highlighted={highlighted === pool.id}
          />
        ))}
      </div>
    );
  }

  return (
    <>
      {poolsView}
      <LotteryRecords pools={list} onOpen={setViewing} />
      <DrawResultDialog
        draws={drawing.result?.draws ?? NO_DRAWS}
        notice={drawing.result?.notice}
        variant="fresh"
        prizes={resultPrizes}
        onRevealed={drawing.settleResult}
        onClose={drawing.closeResult}
      />
      <DrawResultDialog
        draws={!drawing.result && viewing ? [viewing] : NO_DRAWS}
        variant="record"
        onClose={() => setViewing(null)}
      />
    </>
  );
}

/** 抽奖没开：历史记录仍可查看（网关连路由都没有时这一块不显示） */
function RecordsOnly() {
  const [viewing, setViewing] = useState<LotteryDraw | null>(null);
  return (
    <>
      <LotteryRecords pools={NO_POOLS} quietErrors onOpen={setViewing} />
      <DrawResultDialog
        draws={viewing ? [viewing] : NO_DRAWS}
        variant="record"
        onClose={() => setViewing(null)}
      />
    </>
  );
}

function LoadFailed({ pools }: { pools: PoolsQuery }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <FormErrorAlert>
        {t("luchikey.lottery.poolsFailed", {
          error: lotteryErrorMessage(t, pools.error),
        })}
      </FormErrorAlert>
      <PillButton
        variant="outline"
        icon={RotateCw}
        loading={pools.isFetching}
        onClick={() => void pools.refetch()}
      >
        {t("luchikey.lottery.retry")}
      </PillButton>
    </div>
  );
}

const NO_POOLS: readonly LotteryPool[] = [];
const NO_DRAWS: readonly LotteryDraw[] = [];
const NO_PRIZES: readonly LotteryPrize[] = [];

/** 回到「全部功能」看看别的 */
function AllFeaturesButton({
  onNavigate,
}: {
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t } = useTranslation();
  return (
    <PillButton variant="outline" onClick={() => onNavigate("lkAll")}>
      {t("luchikey.lottery.allFeatures")}
    </PillButton>
  );
}

function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div
      data-testid="lk-lottery-empty"
      className="lk-row flex flex-col items-center gap-2 px-6 py-10 text-center"
    >
      <RoundBadge icon={Gift} tone="amber" size={44} />
      <p className="m-0 text-[15px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]">
        {title}
      </p>
      <p className="m-0 max-w-[420px] text-[13px] leading-5 text-[var(--lk-ink-3)]">
        {body}
      </p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

function SignedOutState() {
  const { t } = useTranslation();
  const { openLogin } = useRelayAccountActions();
  return (
    <div className="lk-row flex flex-col items-center gap-3 px-6 py-10 text-center">
      <RoundBadge icon={Gift} tone="amber" size={44} />
      <p className="m-0 text-[13px] leading-5 text-[var(--lk-ink-2)]">
        {t("luchikey.lottery.signedOut")}
      </p>
      <PillButton icon={LogIn} onClick={openLogin}>
        {t("luchikey.lottery.signIn")}
      </PillButton>
    </div>
  );
}

function PoolsSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-3">
      {[0, 1].map((index) => (
        <div
          key={index}
          className="h-[220px] rounded-[var(--lk-radius-card)] bg-[var(--lk-fill)] motion-safe:animate-pulse"
        />
      ))}
    </div>
  );
}
