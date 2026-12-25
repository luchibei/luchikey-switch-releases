import { forwardRef, useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Info, ShieldAlert, TriangleAlert } from "lucide-react";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  TICKET_BODY_MAX,
  TICKET_TITLE_MAX,
  codePoints,
} from "@/lib/api/relayTickets";
import { cn } from "@/lib/utils";
import { LinkifiedText } from "./TicketParts";
import { looksLikeSecret } from "./ticketDraft";
import { isSendShortcut } from "./ticketForm";

/*
 * 「提交工单」和回复框用的表单部件：提交须知、未关闭到上限的提示、分类、标题、正文、
 * 字数、别贴 Key 的提醒。字数按码位数算（和网关一样，emoji 算一个）。
 */

/** 管理员写的提交须知：多行纯文本，原样换行，只有 http(s) 链接能点 */
export function NoticeBox({ text }: { text: string }) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t("luchikey.tickets.create.notice")}
      className="flex items-start gap-2.5 rounded-[16px] bg-[var(--lk-notice-bg)] px-3 py-2.5"
    >
      <Info
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0 text-[var(--lk-status-info-fg)]"
      />
      <p className="m-0 min-w-0 whitespace-pre-wrap break-words text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
        <LinkifiedText text={text.trim()} />
      </p>
    </section>
  );
}

/** 未关闭的工单到上限了：说清楚为什么不能提交，给个去关的入口 */
export function LimitNotice({
  open,
  max,
  onShowOpen,
  disabled = false,
}: {
  open: number;
  max: number;
  onShowOpen: () => void;
  /** 工单正在提交：先不离开这一页 */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="flex flex-col items-start gap-1 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2.5 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]"
    >
      <p className="m-0">
        {t("luchikey.tickets.create.maxOpen", { open, max })}
      </p>
      <PillButton
        variant="link"
        size="sm"
        className="-ms-3"
        disabled={disabled}
        onClick={onShowOpen}
      >
        {t("luchikey.tickets.create.showOpen")}
      </PillButton>
    </div>
  );
}

/** 字数：超了变红 */
export function CharCounter({ count, max }: { count: number; max: number }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        "lk-num shrink-0 text-[11.5px] leading-4",
        count > max
          ? "font-bold text-[var(--lk-danger-fg)]"
          : "text-[var(--lk-ink-3)]",
      )}
    >
      {t("luchikey.tickets.create.counter", { n: count, max })}
    </span>
  );
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p
      id={id}
      className="m-0 text-[12px] font-medium leading-4 text-[var(--lk-danger-fg)]"
    >
      {children}
    </p>
  );
}

interface CategoryPickerProps {
  categories: readonly string[];
  /** 选中的分类；没选是空串 */
  value: string;
  onChange: (category: string) => void;
  error: string | null;
}

/** 分类：管理员配的几个，一点就选上（比下拉框少点一下）；ref 指向这一组，没选时聚焦到第一个 */
export const CategoryPicker = forwardRef<HTMLDivElement, CategoryPickerProps>(
  function CategoryPicker({ categories, value, onChange, error }, ref) {
    const { t } = useTranslation();
    const labelId = useId();
    const errorId = useId();
    return (
      <div className="flex flex-col gap-1.5">
        <span id={labelId} className={FIELD_LABEL_CLASS}>
          {t("luchikey.tickets.create.category")}
        </span>
        <div
          ref={ref}
          role="group"
          aria-labelledby={labelId}
          aria-describedby={error ? errorId : undefined}
          className="flex flex-wrap gap-1.5"
        >
          {categories.map((category, index) => {
            const selected = category === value;
            return (
              <button
                // 管理员配重了名字也不出错：位置才是唯一的
                key={`${index}-${category}`}
                type="button"
                aria-pressed={selected}
                onClick={() => onChange(category)}
                className={cn(
                  "h-8 max-w-full truncate rounded-full px-3.5 text-[12.5px] font-bold motion-safe:transition-colors",
                  selected
                    ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                    : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill-hover)]",
                  error &&
                    !selected &&
                    "shadow-[inset_0_0_0_1px_var(--lk-danger)]",
                )}
              >
                {category}
              </button>
            );
          })}
        </div>
        {error && <FieldError id={errorId}>{error}</FieldError>}
      </div>
    );
  },
);

interface TextFieldProps {
  value: string;
  onChange: (value: string) => void;
  error: string | null;
}

export const TitleField = forwardRef<HTMLInputElement, TextFieldProps>(
  function TitleField({ value, onChange, error }, ref) {
    const { t } = useTranslation();
    const id = useId();
    const errorId = useId();
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={id} className={FIELD_LABEL_CLASS}>
            {t("luchikey.tickets.create.titleLabel")}
          </label>
          <CharCounter
            count={codePoints(value.trim())}
            max={TICKET_TITLE_MAX}
          />
        </div>
        <Input
          ref={ref}
          id={id}
          value={value}
          placeholder={t("luchikey.tickets.create.titlePlaceholder")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onChange(event.target.value)}
          className={FIELD_CLASS}
        />
        {error && <FieldError id={errorId}>{error}</FieldError>}
      </div>
    );
  },
);

interface BodyFieldProps extends TextFieldProps {
  /** 正文最大字符数（按码位数），默认 `TICKET_BODY_MAX` */
  max?: number;
  /** Ctrl / ⌘ + Enter：提交 */
  onSubmit: () => void;
}

export const BodyField = forwardRef<HTMLTextAreaElement, BodyFieldProps>(
  function BodyField(
    { value, max = TICKET_BODY_MAX, onChange, onSubmit, error },
    ref,
  ) {
    const { t } = useTranslation();
    const id = useId();
    const errorId = useId();
    const maxChars =
      typeof max === "number" && Number.isFinite(max) && max > 0
        ? Math.floor(max)
        : TICKET_BODY_MAX;
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={id} className={FIELD_LABEL_CLASS}>
            {t("luchikey.tickets.create.bodyLabel")}
          </label>
          <CharCounter count={codePoints(value.trim())} max={maxChars} />
        </div>
        <Textarea
          ref={ref}
          id={id}
          rows={6}
          value={value}
          placeholder={t("luchikey.tickets.create.bodyPlaceholder")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (!isSendShortcut(event)) return;
            event.preventDefault();
            onSubmit();
          }}
          className={cn(
            FIELD_CLASS,
            "h-auto min-h-[132px] resize-y py-2.5 leading-5",
          )}
        />
        {error && <FieldError id={errorId}>{error}</FieldError>}
      </div>
    );
  },
);

/** 像是贴了 API Key、登录令牌：提醒一句（不拦） */
export function SecretWarning() {
  const { t } = useTranslation();
  return (
    <p
      role="alert"
      className="m-0 flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]"
    >
      <TriangleAlert
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0"
      />
      <span className="min-w-0">
        {t("luchikey.tickets.create.secretDetected")}
      </span>
    </p>
  );
}

/** 固定的「别填 Key 原文、密码、验证码」，内容里像有 Key 时再加一条醒目的 */
export function SecretTips({ text }: { text: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5">
      <p className="m-0 flex items-center gap-1.5 text-[12px] leading-4 text-[var(--lk-ink-3)]">
        <ShieldAlert
          aria-hidden="true"
          className="lk-icon h-3.5 w-3.5 shrink-0"
        />
        {t("luchikey.tickets.create.secretTip")}
      </p>
      {looksLikeSecret(text) && <SecretWarning />}
    </div>
  );
}
