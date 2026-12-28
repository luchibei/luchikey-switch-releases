import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { MessageSquarePlus, RotateCw, Send } from "lucide-react";
import {
  DialogActions,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import {
  TICKET_TITLE_MAX,
  effectiveTicketBodyMax,
  getActiveTicketBan,
  isTicketsDisabled,
  ticketsApi,
} from "@/lib/api/relayTickets";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import {
  BodyField,
  CategoryPicker,
  LimitNotice,
  NoticeBox,
  SecretTips,
  TitleField,
} from "./TicketFormFields";
import { TicketsDisabledState, TicketsHeader } from "./TicketParts";
import {
  chosenCategory,
  draftProblems,
  hasProblems,
  type CreateDraft,
  type DraftProblems,
  type FieldProblem,
} from "./ticketForm";
import { useDialogTicketSummary } from "./ticketQueries";
import { useCooldown } from "../account/useCooldown";
import {
  summaryIsStale,
  ticketBanMessage,
  ticketErrorMessage,
  ticketTooFastRetrySeconds,
} from "./ticketText";

interface TicketCreateViewProps {
  draft: CreateDraft;
  onDraftChange: Dispatch<SetStateAction<CreateDraft>>;
  /**
   * 正在提交。记在外面（`TicketsBody`）不记在这一页：这一页换下去再挂上也知道，同一张工单
   * 不会再提交一次
   */
  sending: boolean;
  onSendingChange: (sending: boolean) => void;
  /** 回到「我的工单」（草稿留着）；正在提交时「返回」是灰的 */
  onBack: () => void;
  /** 未关闭的到上限时：去列表看未关闭的 */
  onShowOpen: () => void;
  /** 提交成功：直接进新工单的对话 */
  onCreated: (id: number) => void;
  /** 已存在的旧草稿提示（从订单/失败请求预填打开且存在未提交草稿时） */
  savedDraftBanner?: {
    onRestore: () => void;
    onDiscard: () => void;
  };
  onClose: () => void;
}

/**
 * 提交工单：先给管理员的提交须知；配了分类时必须选一个（从失败的请求、订单过来的预先选好）；
 * 标题、正文带字数；提醒别贴 Key 原文，像贴了 Key 时再醒目地提醒一次。未关闭的到上限时、
 * 概况（分类）还没取到时不能提交；提交中留在这一页等结果（成功了进新工单，失败了在这里说）。
 */
export function TicketCreateView({
  draft,
  onDraftChange,
  sending,
  onSendingChange,
  onBack,
  onShowOpen,
  onCreated,
  savedDraftBanner,
  onClose,
}: TicketCreateViewProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const summary = useDialogTicketSummary();
  const [showProblems, setShowProblems] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const cooldown = useCooldown();
  const coolingDown = cooldown.remaining > 0;
  const categoryRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const submittingRef = useRef(false);
  const submittedRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useInitialFocus(titleRef, bodyRef);

  const categories = summary.data?.categories ?? [];
  const category = chosenCategory(draft, categories);
  const maxBodyChars = effectiveTicketBodyMax(summary.data);
  const ban = getActiveTicketBan(summary.data);
  const problems = draftProblems(
    { category, title: draft.title, body: draft.body },
    categories,
    maxBodyChars,
  );
  const atLimit =
    summary.data !== undefined &&
    summary.data.openCount >= summary.data.maxOpen;
  // 概况还在取、或者没取到（失败时表单上有「重试」）：不知道要不要选分类。这时发出去，网关配了
  // 分类就会回「分类无效」，界面只能说「分类有变动」，其实是分类没取到
  const summaryMissing = summary.data === undefined;
  const disabled = isTicketsDisabled(summary.error);
  const writeBlocked = ban !== null;

  const update = (patch: Partial<CreateDraft>) => {
    onDraftChange((current) => ({ ...current, ...patch }));
    if (!coolingDown) setSubmitError(null);
  };

  const fieldError = (
    problem: FieldProblem | undefined,
    requiredKey: string,
    tooLongKey: string,
    max: number,
  ): string | null => {
    if (!showProblems || !problem) return null;
    return problem === "required" ? t(requiredKey) : t(tooLongKey, { max });
  };

  const focusProblem = (found: DraftProblems) => {
    if (found.category) {
      categoryRef.current?.querySelector("button")?.focus();
    } else if (found.title) {
      titleRef.current?.focus();
    } else {
      bodyRef.current?.focus();
    }
  };

  const submit = async () => {
    // 概况还没取到（不知道要不要选分类）、被禁用、冷却中、到了上限、正在提交或已提交成功：不发
    if (
      submittingRef.current ||
      submittedRef.current ||
      sending ||
      coolingDown ||
      writeBlocked ||
      atLimit ||
      summaryMissing
    ) {
      return;
    }
    if (hasProblems(problems)) {
      setShowProblems(true);
      focusProblem(problems);
      return;
    }
    submittingRef.current = true;
    onSendingChange(true);
    setSubmitError(null);
    const target = captureProfileTarget(queryClient);
    try {
      const detail = await ticketsApi.create({
        category,
        title: draft.title.trim(),
        body: draft.body.trim(),
      });
      if (!isSameSessionTarget(queryClient, target)) return;
      submittedRef.current = true;
      toast.success(t("luchikey.tickets.create.submitted"));
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.tickets });
      // 对话直接用提交的回应打开，不用等再取一次
      queryClient.setQueryData(relayQueryKeys.ticket(detail.ticket.id), detail);
      if (mountedRef.current) onCreated(detail.ticket.id);
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      const retrySeconds = ticketTooFastRetrySeconds(error);
      if (retrySeconds !== null) {
        cooldown.start(retrySeconds);
      }
      setSubmitError(
        ticketErrorMessage(t, error, {
          maxOpen: summary.data?.maxOpen,
          locale: i18n.language,
        }),
      );
      reportError(error);
      // 分类改了、未关闭的满了：取一次新的概况，界面跟着变
      if (summaryIsStale(error)) void summary.refetch();
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) onSendingChange(false);
    }
  };

  return (
    <>
      <TicketsHeader
        icon={MessageSquarePlus}
        title={t("luchikey.tickets.create.title")}
        description={t("luchikey.tickets.create.subtitle")}
        onBack={onBack}
        backDisabled={sending}
        urgentContact
      />
      {/* 窗口矮时只滚表单：标题和底下的按钮一直看得见 */}
      <div className="min-h-0 flex-auto overflow-y-auto">
        {disabled ? (
          <div className="px-7">
            <TicketsDisabledState />
          </div>
        ) : (
          <div className="flex flex-col gap-3.5 px-7 pb-3 pt-2">
            {savedDraftBanner && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-[var(--lk-status-info-bg)] px-3.5 py-2 text-[12px] leading-[17px] text-[var(--lk-ink-1)]"
              >
                <span>
                  {t("luchikey.tickets.create.savedDraftDetected", {
                    defaultValue:
                      "检测到未提交的草稿，当前内容暂未覆盖旧草稿。",
                  })}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <PillButton
                    size="sm"
                    variant="outline"
                    disabled={sending}
                    onClick={savedDraftBanner.onRestore}
                  >
                    {t("luchikey.tickets.create.restoreDraft", {
                      defaultValue: "恢复旧草稿",
                    })}
                  </PillButton>
                  <PillButton
                    size="sm"
                    variant="link"
                    disabled={sending}
                    onClick={savedDraftBanner.onDiscard}
                  >
                    {t("luchikey.tickets.create.replaceDraft", {
                      defaultValue: "用当前内容覆盖",
                    })}
                  </PillButton>
                </div>
              </div>
            )}
            {ban && (
              <FormErrorAlert>
                {ticketBanMessage(t, ban, i18n.language)}
              </FormErrorAlert>
            )}
            {summary.data && summary.data.notice.trim() !== "" && (
              <NoticeBox text={summary.data.notice} />
            )}
            {summary.isError && (
              <div className="flex flex-wrap items-center gap-2">
                <FormErrorAlert>
                  {t("luchikey.tickets.create.summaryFailed", {
                    error: ticketErrorMessage(t, summary.error, {
                      locale: i18n.language,
                    }),
                  })}
                </FormErrorAlert>
                <PillButton
                  variant="outline"
                  size="sm"
                  icon={RotateCw}
                  loading={summary.isFetching}
                  onClick={() => void summary.refetch()}
                >
                  {t("luchikey.tickets.retry")}
                </PillButton>
              </div>
            )}
            {atLimit && summary.data && (
              <LimitNotice
                open={summary.data.openCount}
                max={summary.data.maxOpen}
                onShowOpen={onShowOpen}
                disabled={sending}
              />
            )}
            {summary.isPending ? (
              <div
                aria-hidden="true"
                className="h-[58px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
              />
            ) : (
              categories.length > 0 && (
                <CategoryPicker
                  ref={categoryRef}
                  categories={categories}
                  value={category}
                  onChange={(value) => update({ category: value })}
                  error={
                    showProblems && problems.category
                      ? t("luchikey.tickets.create.needCategory")
                      : null
                  }
                />
              )
            )}
            <TitleField
              ref={titleRef}
              value={draft.title}
              onChange={(title) => update({ title })}
              error={fieldError(
                problems.title,
                "luchikey.tickets.create.needTitle",
                "luchikey.tickets.create.titleTooLong",
                TICKET_TITLE_MAX,
              )}
            />
            <BodyField
              ref={bodyRef}
              value={draft.body}
              max={maxBodyChars}
              onChange={(body) => update({ body })}
              onSubmit={() => void submit()}
              error={fieldError(
                problems.body,
                "luchikey.tickets.create.needBody",
                "luchikey.tickets.create.bodyTooLong",
                maxBodyChars,
              )}
            />
            <SecretTips text={`${draft.title}\n${draft.body}`} />
            {submitError && <FormErrorAlert>{submitError}</FormErrorAlert>}
          </div>
        )}
      </div>
      <DialogActions>
        <PillButton variant="muted" disabled={sending} onClick={onClose}>
          {t("luchikey.tickets.close")}
        </PillButton>
        {!disabled && (
          <PillButton
            icon={Send}
            loading={sending}
            disabled={
              sending ||
              coolingDown ||
              writeBlocked ||
              atLimit ||
              summaryMissing
            }
            onClick={() => void submit()}
          >
            {coolingDown
              ? t("luchikey.tickets.create.submitCooldown", {
                  seconds: cooldown.remaining,
                  defaultValue: `${cooldown.remaining}s 后可提交`,
                })
              : t("luchikey.tickets.create.submit")}
          </PillButton>
        )}
      </DialogActions>
    </>
  );
}

/**
 * 进「提交工单」时放好光标：预填了标题（从失败的请求、订单过来）就放到正文末尾接着写，
 * 否则从标题开始。
 */
function useInitialFocus(
  titleRef: RefObject<HTMLInputElement>,
  bodyRef: RefObject<HTMLTextAreaElement>,
) {
  useEffect(() => {
    const title = titleRef.current;
    const body = bodyRef.current;
    if (title && body && title.value.trim() !== "") {
      const end = body.value.length;
      body.focus();
      body.setSelectionRange(end, end);
      body.scrollTop = body.scrollHeight;
      return;
    }
    title?.focus();
  }, [titleRef, bodyRef]);
}
