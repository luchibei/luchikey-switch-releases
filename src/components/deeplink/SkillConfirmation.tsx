import { useTranslation } from "react-i18next";
import { getAppLabel } from "@/config/appConfig";
import { DeepLinkImportRequest } from "../../lib/api/deeplink";

export function SkillConfirmation({
  request,
}: {
  request: DeepLinkImportRequest;
}) {
  const { t } = useTranslation();
  const directory = request.directory?.trim();
  const enabled = request.enabled !== false;
  const targetApp = request.app?.trim() || "claude";

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">{t("deeplink.skill.title")}</h3>

      <div>
        <label className="block text-sm font-medium text-fg-2">
          {t("deeplink.skill.repo")}
        </label>
        <div className="mt-1 text-sm font-mono bg-subtle p-2 rounded border break-all">
          {request.repo}
        </div>
      </div>

      {directory && (
        <div>
          <label className="block text-sm font-medium text-fg-2">
            {t("deeplink.skill.directory")}
          </label>
          <div className="mt-1 text-sm font-mono bg-subtle p-2 rounded border break-all">
            {directory}
          </div>
        </div>
      )}

      {directory && (
        <div>
          <label className="block text-sm font-medium text-fg-2">
            {t("deeplink.app")}
          </label>
          <div className="mt-1 text-sm">{getAppLabel(targetApp)}</div>
        </div>
      )}

      <div>
        <label className="block text-sm font-medium text-fg-2">
          {t("deeplink.skill.branch")}
        </label>
        <div className="mt-1 text-sm">{request.branch || "main"}</div>
      </div>

      <div>
        <label className="block text-sm font-medium text-fg-2">
          {t("deeplink.skill.status")}
        </label>
        <div className="mt-1">
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium ${
              enabled
                ? "bg-success-soft text-success-text"
                : "bg-subtle text-fg-2"
            }`}
          >
            {enabled
              ? directory
                ? t("deeplink.skill.statusInstall")
                : t("deeplink.skill.statusEnabled")
              : t("deeplink.skill.statusDisabled")}
          </span>
        </div>
      </div>

      <div className="text-fg-1 text-sm bg-subtle p-3 rounded border border-border-strong">
        <p>
          <span aria-hidden="true">ℹ️ </span>
          {t("deeplink.skill.hint")}
        </p>
        <p className="mt-1">
          {directory && enabled
            ? t("deeplink.skill.installHintDetail", {
                app: getAppLabel(targetApp),
              })
            : t("deeplink.skill.hintDetail")}
        </p>
      </div>
    </div>
  );
}
