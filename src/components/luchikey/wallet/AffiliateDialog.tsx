import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, RotateCw, Users } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  affiliateApi,
  isAffiliateQuotaEmpty,
  type AffiliateDetail,
} from "@/lib/api/relayAffiliate";
import { formatUsd } from "@/lib/luchikey/format";
import {
  isSignedOutError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
  useProfile,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { useAffiliate, useAffiliateEnabled } from "../account/supportQueries";
import { AgentResellerSection } from "./AgentResellerSection";
import {
  AffiliateHowTo,
  AffiliateInviteCard,
  AffiliateInviteeRewards,
  AffiliateInvitees,
  AffiliateStats,
  AffiliateUnlockProgress,
  hasInviteeSignupRewards,
} from "./affiliateSections";

export interface AffiliateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * 邀请返利（原生，不再打开网页控制台）：邀请码、邀请链接、分享文案和二维码，返利的数字，
 * 把可转入的额度一次全部转入余额（先确认），怎么得到返利，邀请到的朋友。
 * 1000×600 的窗口里也放得下：中间一块自己滚动，标题和底下的按钮一直看得见。
 */
export function AffiliateDialog({ open, onOpenChange }: AffiliateDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-[600px]"
        data-testid="lk-affiliate-dialog"
      >
        <DialogHeading
          icon={Users}
          tone="green"
          title={t("luchikey.affiliate.title")}
          description={t("luchikey.affiliate.subtitle")}
        />
        {/* 打开时才取数据（取的时候网关顺带把冻结期满的额度变成可转） */}
        {open && <AffiliateBody onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

type AffiliateQuery = ReturnType<typeof useAffiliate>;

function AffiliateBody({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const affiliate = useAffiliate();
  const isAgent = affiliate.data?.isAgent === true;
  if (isAgent) {
    return <AgentAffiliateBody affiliate={affiliate} onClose={onClose} />;
  }
  return (
    <AffiliateBodyInner
      affiliate={affiliate}
      isAgent={false}
      activeTab="referral"
      onPickTab={() => undefined}
      onClose={onClose}
      t={t}
      language={i18n.language}
    />
  );
}

/** 仅代理商账号才读取站点开关以决定默认页签（避免普通用户多发一次 settings.public 查询） */
function AgentAffiliateBody({
  affiliate,
  onClose,
}: {
  affiliate: AffiliateQuery;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const affiliateEnabled = useAffiliateEnabled();
  const [pickedTab, setPickedTab] = useState<"referral" | "agent" | null>(null);
  const activeTab: "referral" | "agent" =
    pickedTab ?? (affiliateEnabled ? "referral" : "agent");
  return (
    <AffiliateBodyInner
      affiliate={affiliate}
      isAgent
      activeTab={activeTab}
      onPickTab={setPickedTab}
      onClose={onClose}
      t={t}
      language={i18n.language}
    />
  );
}

function AffiliateBodyInner({
  affiliate,
  isAgent,
  activeTab,
  onPickTab,
  onClose,
  t,
  language,
}: {
  affiliate: AffiliateQuery;
  isAgent: boolean;
  activeTab: "referral" | "agent";
  onPickTab: (tab: "referral" | "agent") => void;
  onClose: () => void;
  t: ReturnType<typeof useTranslation>["t"];
  language: string;
}) {
  const available = affiliate.data?.available ?? 0;
  const frozen = affiliate.data?.frozen ?? 0;
  const emptyNoteId = useId();
  const showEmptyNote =
    activeTab === "referral" && Boolean(affiliate.data) && available <= 0;
  const { transferring, transfer } = useAffiliateTransfer();
  // 确认框里的金额在打开时记下：转完缓存里变成 0，关闭的动画里也不会跳成 $0.00
  const [confirm, setConfirm] = useState({ open: false, amount: 0 });
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const confirmTransfer = async () => {
    const settled = await transfer();
    if (mountedRef.current && settled) {
      setConfirm((current) => ({ ...current, open: false }));
    }
  };

  return (
    <>
      {isAgent && (
        <div className="px-7 pt-1">
          <SegmentedSwitch
            value={activeTab}
            onChange={onPickTab}
            ariaLabel={t("luchikey.affiliate.tabsLabel")}
            options={[
              { value: "referral", label: t("luchikey.affiliate.tabReferral") },
              { value: "agent", label: t("luchikey.affiliate.tabAgent") },
            ]}
          />
        </div>
      )}
      {activeTab === "agent" ? (
        <div className="min-h-0 flex-auto overflow-y-auto">
          <div className="flex flex-col gap-4 px-7 pb-2 pt-2">
            <AgentResellerSection />
          </div>
        </div>
      ) : (
        <AffiliateContent affiliate={affiliate} />
      )}
      <DialogActions>
        {showEmptyNote && (
          <p
            id={emptyNoteId}
            className="me-auto min-w-0 basis-full self-center text-[12px] leading-[17px] text-[var(--lk-ink-3)] sm:basis-auto"
          >
            {frozen > 0
              ? t("luchikey.affiliate.quotaEmptyFrozen", {
                  amount: formatUsd(frozen, language),
                })
              : t("luchikey.affiliate.quotaEmpty")}
          </p>
        )}
        {activeTab === "referral" && affiliate.isError && (
          <PillButton
            variant="outline"
            icon={RotateCw}
            loading={affiliate.isFetching}
            onClick={() => void affiliate.refetch()}
          >
            {t("luchikey.home.retry")}
          </PillButton>
        )}
        <PillButton variant="muted" onClick={onClose}>
          {t("common.close")}
        </PillButton>
        {activeTab === "referral" && (
          <PillButton
            icon={ArrowDownToLine}
            loading={transferring}
            disabled={available <= 0}
            aria-describedby={showEmptyNote ? emptyNoteId : undefined}
            onClick={() => setConfirm({ open: true, amount: available })}
          >
            {t("luchikey.affiliate.transfer")}
          </PillButton>
        )}
      </DialogActions>
      <ConfirmDialog
        isOpen={confirm.open}
        title={t("luchikey.affiliate.transferTitle")}
        message={t("luchikey.affiliate.transferConfirm", {
          amount: formatUsd(confirm.amount, language),
        })}
        confirmText={t("luchikey.affiliate.transferConfirmButton")}
        cancelText={t("luchikey.affiliate.transferCancel")}
        variant="info"
        zIndex="top"
        pending={transferring}
        onConfirm={() => void confirmTransfer()}
        onCancel={() => setConfirm((current) => ({ ...current, open: false }))}
      />
    </>
  );
}

/**
 * 中间自己滚动的一块（窗口矮时只滚这一块，标题和底下的按钮一直看得见）：取到了画邀请卡、
 * 数字、说明和朋友；一次都没取到说原因；还在取画占位。
 */
function AffiliateContent({ affiliate }: { affiliate: AffiliateQuery }) {
  const { t } = useTranslation();
  const profile = useProfile();
  const totalRecharged = profile.data?.totalRecharged;
  const detail = affiliate.data;
  const failed = affiliate.isError ? (
    <FormErrorAlert>
      {t("luchikey.affiliate.loadFailed", {
        error: relayErrorMessage(t, affiliate.error),
      })}
    </FormErrorAlert>
  ) : null;

  return (
    <div className="min-h-0 flex-auto overflow-y-auto">
      <div className="flex flex-col gap-4 px-7 pb-2 pt-2">
        {detail ? (
          <>
            {/* 刷新失败时照样显示上次的数字，说一声 */}
            {failed}
            <AffiliateInviteCard detail={detail} />
            <AffiliateUnlockProgress
              totalRecharged={totalRecharged}
              hasInviteeRewards={hasInviteeSignupRewards(detail)}
              thresholdUsd={detail.inviterRechargeThresholdUsd}
            />
            <AffiliateInviteeRewards detail={detail} />
            <AffiliateStats detail={detail} />
            <AffiliateHowTo detail={detail} totalRecharged={totalRecharged} />
            <AffiliateInvitees
              invitees={detail.invitees}
              capUsd={detail.inviteeRebateCapUsd}
            />
          </>
        ) : (
          (failed ?? <BodySkeleton />)
        )}
      </div>
    </div>
  );
}

/** 按用户维度的模块级在途转入锁：弹窗快速关闭再打开时仍拦住重复提交，避免误弹 AFFILIATE_QUOTA_EMPTY */
const inFlightTransferUsers = new Set<string>();
const transferListeners = new Set<() => void>();

function notifyTransferListeners() {
  transferListeners.forEach((listener) => listener());
}

function subscribeTransferState(listener: () => void) {
  transferListeners.add(listener);
  return () => {
    transferListeners.delete(listener);
  };
}

function transferGuardKey(target: {
  userId: number | null;
  epoch: number;
}): string {
  return target.userId !== null
    ? `user:${target.userId}`
    : `session:${target.epoch}`;
}

/**
 * 把可转入的额度全部转入余额（网关一次转完，不能只转一部分）。成功、没有可转的、出错都给
 * 提示；返利的数字、余额跟着刷新，兑换记录里会多一条「返利转入」。
 */
function useAffiliateTransfer() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const guardKey = transferGuardKey(captureProfileTarget(queryClient));
  const transferring = useSyncExternalStore(
    subscribeTransferState,
    () => inFlightTransferUsers.has(guardKey),
    () => false,
  );

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.affiliate });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard });
    void queryClient.invalidateQueries({
      queryKey: ["luchikey-relay", "billing"],
    });
  };

  const transfer = async (): Promise<boolean> => {
    const target = captureProfileTarget(queryClient);
    const key = transferGuardKey(target);
    if (inFlightTransferUsers.has(key)) return false;
    inFlightTransferUsers.add(key);
    notifyTransferListeners();
    try {
      const result = await affiliateApi.transfer();
      if (!isSameSessionTarget(queryClient, target)) return false;
      toast.success(
        t("luchikey.affiliate.transferred", {
          amount: formatUsd(result.transferred, i18n.language),
        }),
      );
      // 网关已经清零：缓存里的可转入额度先改成 0（按钮马上变灰），再按网关的数字刷新
      queryClient.setQueryData<AffiliateDetail>(
        relayQueryKeys.affiliate,
        (current) => current && { ...current, available: 0 },
      );
      refresh();
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.redeemHistory,
      });
      return true;
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return false;
      // 登录失效：界面回到未登录（交给 reportError），不另外提示
      if (isSignedOutError(error)) {
        reportError(error);
        return true;
      }
      // 转没转成以网关为准：重新取一次（连接断在半路时可能其实已经转了）
      refresh();
      if (isAffiliateQuotaEmpty(error)) {
        toast.info(t("luchikey.affiliate.quotaEmpty"));
      } else {
        toast.error(
          t("luchikey.affiliate.transferFailed", {
            error: relayErrorMessage(t, error),
          }),
        );
      }
      return true;
    } finally {
      inFlightTransferUsers.delete(key);
      notifyTransferListeners();
    }
  };

  return { transferring, transfer };
}

/** 还没取到：邀请卡和数字两块灰色占位 */
function BodySkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-4">
      <div className="h-[170px] rounded-[26px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
      <div className="h-[190px] rounded-[22px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
    </div>
  );
}
