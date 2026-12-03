import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SegmentedSwitch } from "@/components/luchikey/kit";
import { CopyValueButton } from "./CopyValueButton";
import {
  buildSnippet,
  defaultShell,
  SNIPPET_IDS,
  type KeyEndpoints,
  type SnippetId,
  type SnippetShell,
} from "./keySnippets";

const SHELLS: readonly SnippetShell[] = ["powershell", "bash"];

interface ElsewhereSnippetsProps {
  endpoints: KeyEndpoints;
  /** 完整的 Key（复制用） */
  fullKey: string;
  /** 显示的 Key（打码的或完整的） */
  shownKey: string;
  initialSnippet: SnippetId;
}

/** 常用写法：Claude Code / Codex 的环境变量、curl 测试、Python；代码里的 Key 跟着「显示完整 Key」走，复制的总是完整的 */
export function ElsewhereSnippets({
  endpoints,
  fullKey,
  shownKey,
  initialSnippet,
}: ElsewhereSnippetsProps) {
  const { t } = useTranslation();
  const [snippet, setSnippet] = useState<SnippetId>(initialSnippet);
  const [shell, setShell] = useState<SnippetShell>(() =>
    defaultShell(typeof navigator === "undefined" ? "" : navigator.userAgent),
  );
  // Python 的写法不分系统
  const usesShell = snippet !== "python";
  const code = buildSnippet(snippet, endpoints, shownKey, shell);
  const copyCode = buildSnippet(snippet, endpoints, fullKey, shell);
  const title = t(`luchikey.keyTools.elsewhere.snippet.${snippet}`);

  return (
    <section
      aria-label={t("luchikey.keyTools.elsewhere.snippets")}
      className="flex flex-col gap-2"
    >
      <h3 className="m-0 text-[13px] font-semibold leading-[18px] text-[var(--lk-ink-2)]">
        {t("luchikey.keyTools.elsewhere.snippets")}
      </h3>
      <SegmentedSwitch
        ariaLabel={t("luchikey.keyTools.elsewhere.snippets")}
        value={snippet}
        onChange={setSnippet}
        options={SNIPPET_IDS.map((id) => ({
          value: id,
          label: t(`luchikey.keyTools.elsewhere.snippet.${id}`),
        }))}
        className="max-w-full self-start"
      />
      {usesShell && (
        <SegmentedSwitch
          ariaLabel={t("luchikey.keyTools.elsewhere.shell")}
          value={shell}
          onChange={setShell}
          options={SHELLS.map((id) => ({
            value: id,
            label: t(`luchikey.keyTools.elsewhere.shells.${id}`),
          }))}
          className="self-start"
        />
      )}
      <div className="relative">
        <pre
          data-testid="lk-key-snippet"
          aria-label={title}
          className="m-0 max-h-[180px] overflow-auto whitespace-pre rounded-[14px] bg-[var(--lk-fill)] py-3 pe-12 ps-3.5 font-mono text-[12.5px] leading-5 text-[var(--lk-ink-1)]"
        >
          {code}
        </pre>
        <div className="absolute end-2 top-2">
          <CopyValueButton
            value={copyCode}
            secret
            label={t("luchikey.keyTools.elsewhere.copySnippet")}
          />
        </div>
      </div>
      <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
        {t(`luchikey.keyTools.elsewhere.snippetHint.${snippet}`)}
      </p>
    </section>
  );
}
