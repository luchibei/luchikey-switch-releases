import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { CircleAlert, ImageUp, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PillButton } from "@/components/luchikey/kit";
import type { Profile } from "@/lib/api/relayProfile";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
  isStaleProfileTargetError,
} from "../../account/accountQueries";
import { RowNote } from "../parts";
import {
  AVATAR_ACCEPT,
  initialOf,
  isAvatarImageError,
  isInlineImage,
  prepareAvatar,
  type AvatarProblem,
} from "./avatar";
import { useProfileSave } from "./useProfileSave";

const PROBLEM_KEYS: Record<AvatarProblem, string> = {
  notImage: "luchikey.accountErrors.avatarNotImage",
  unreadable: "luchikey.profile.avatarUnreadable",
  tooLarge: "luchikey.accountErrors.avatarTooLarge",
};

/** 换头像失败的原因：本机读图的问题直接说，网关的错（AVATAR_* 已有对应的话）前面加一句 */
function uploadErrorMessage(t: TFunction, error: unknown): string {
  if (isAvatarImageError(error)) return t(PROBLEM_KEYS[error.problem]);
  return t("luchikey.profile.avatarFailed", {
    error: relayErrorMessage(t, error),
  });
}

/** 头像圆圈：内嵌的图片画出来；网址的头像不去取（隐私），和没有头像一样显示邮箱的第一个字 */
function AvatarCircle({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  if (isInlineImage(profile.avatarUrl)) {
    return (
      <img
        src={profile.avatarUrl}
        alt={t("luchikey.profile.avatarAlt")}
        className="h-14 w-14 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="lk-avatar flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-[22px] font-extrabold"
    >
      {initialOf(profile.emailBound ? profile.email : profile.username)}
    </span>
  );
}

type AvatarTask = "upload" | "remove";

/**
 * 头像（圆圈 + 「换头像」「移除头像」），`children` 放在圆圈和按钮中间（邮箱、注册时间这些）。
 * 选的图在本机裁好、压好再上传；上传、移除时按钮转圈，另一个按钮不能点。
 */
export function AvatarEditor({
  profile,
  children,
}: {
  profile: Profile;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const save = useProfileSave();
  const fileRef = useRef<HTMLInputElement>(null);
  const changeButtonRef = useRef<HTMLButtonElement>(null);
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const removedInlineRef = useRef(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const errorId = useId();
  const [task, setTask] = useState<AvatarTask | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingRemote, setConfirmingRemote] = useState(false);

  const remoteAvatar =
    Boolean(profile.avatarUrl) && !isInlineImage(profile.avatarUrl);

  // 内嵌头像直接点「移除头像」成功后按钮会消失：等 task 归 null、「换头像」可聚焦时接过焦点
  useEffect(() => {
    if (
      removedInlineRef.current &&
      task === null &&
      !profile.avatarUrl &&
      (!document.activeElement || document.activeElement === document.body)
    ) {
      removedInlineRef.current = false;
      changeButtonRef.current?.focus();
    } else if (task === null) {
      removedInlineRef.current = false;
    }
  }, [task, profile.avatarUrl]);

  const upload = async (file: File) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setTask("upload");
    setError(null);
    // 在读取并压缩图片之前即锁定发起时的账号快照，防止切号后把旧图片传给新账号
    const target = captureProfileTarget(queryClient);
    try {
      const avatarUrl = await prepareAvatar(file);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      await save({ avatarUrl }, { avatarUrl }, target);
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(t("luchikey.profile.avatarSaved"));
    } catch (failure) {
      if (
        isStaleProfileTargetError(failure) ||
        !isSameSessionTarget(queryClient, target)
      ) {
        return;
      }
      if (mountedRef.current) setError(uploadErrorMessage(t, failure));
      // 读图的问题是本机的，不是登录失效
      if (!isAvatarImageError(failure)) reportError(failure);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setTask(null);
    }
  };

  const remove = async (inline: boolean): Promise<boolean> => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    removedInlineRef.current = inline;
    setTask("remove");
    setError(null);
    const target = captureProfileTarget(queryClient);
    try {
      // 空串是删掉头像
      await save({ avatarUrl: "" }, { avatarUrl: null }, target);
      if (!isSameSessionTarget(queryClient, target)) return false;
      toast.success(t("luchikey.profile.avatarRemoved"));
      return true;
    } catch (failure) {
      removedInlineRef.current = false;
      if (
        isStaleProfileTargetError(failure) ||
        !isSameSessionTarget(queryClient, target)
      ) {
        return false;
      }
      if (mountedRef.current) {
        setError(
          t("luchikey.profile.removeFailed", {
            error: relayErrorMessage(t, failure),
          }),
        );
      }
      reportError(failure);
      return false;
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setTask(null);
    }
  };

  const onFileChosen = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // 清空选择：同一张图再选一次也会触发
    event.target.value = "";
    if (file) void upload(file);
  };

  return (
    <div className="flex flex-col gap-2">
      <div
        className="flex flex-wrap items-center gap-x-4 gap-y-3"
        aria-busy={task !== null || undefined}
      >
        <AvatarCircle profile={profile} />
        <div className="min-w-0 flex-1 basis-[200px]">{children}</div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <PillButton
            ref={changeButtonRef}
            variant="soft"
            size="sm"
            icon={ImageUp}
            loading={task === "upload"}
            disabled={task !== null}
            aria-describedby={error ? errorId : undefined}
            onClick={() => fileRef.current?.click()}
          >
            {t("luchikey.profile.changeAvatar")}
          </PillButton>
          {profile.avatarUrl && (
            <PillButton
              ref={removeButtonRef}
              variant="ghost"
              size="sm"
              icon={Trash2}
              loading={task === "remove"}
              disabled={task !== null}
              onClick={() => {
                if (remoteAvatar) {
                  setConfirmingRemote(true);
                } else {
                  void remove(true);
                }
              }}
            >
              {t("luchikey.profile.removeAvatar")}
            </PillButton>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept={AVATAR_ACCEPT}
          aria-label={t("luchikey.profile.chooseAvatar")}
          tabIndex={-1}
          className="hidden"
          data-testid="lk-avatar-file"
          onChange={onFileChosen}
        />
      </div>
      {remoteAvatar && (
        <RowNote>{t("luchikey.profile.remoteAvatarHint")}</RowNote>
      )}
      {error && (
        <p
          id={errorId}
          role="alert"
          className="m-0 flex items-start gap-1.5 text-[12.5px] font-medium leading-[18px] text-[var(--lk-danger-fg)]"
        >
          <CircleAlert
            aria-hidden="true"
            className="lk-icon mt-px h-4 w-4 shrink-0"
          />
          <span className="min-w-0">{error}</span>
        </p>
      )}
      <ConfirmDialog
        isOpen={confirmingRemote}
        title={t("luchikey.profile.removeRemoteTitle")}
        message={t("luchikey.profile.removeRemoteMessage")}
        confirmText={t("luchikey.profile.removeRemoteConfirm")}
        cancelText={t("luchikey.profile.removeRemoteCancel")}
        variant="destructive"
        pending={task === "remove"}
        onConfirm={() =>
          void remove(false).then(() => {
            setConfirmingRemote(false);
          })
        }
        onCancel={() => setConfirmingRemote(false)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = removeButtonRef.current?.isConnected
            ? removeButtonRef.current
            : changeButtonRef.current;
          target?.focus();
        }}
      />
    </div>
  );
}
