import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Bird, Code, RefreshCw } from "lucide-react";
import { PillButton, SheetHeader } from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import type { GlobalPage } from "@/lib/navigation";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { relayQueryKeys } from "../account/queries";
import { PelicanApiDialog } from "./PelicanApiDialog";
import { PelicanGallery } from "./PelicanGallery";
import type { PelicanGroupFilterValue } from "./PelicanGroupFilter";
import { subscribePelicanIntent, takePelicanIntent } from "./pelicanIntent";
import { usePelicanList } from "./pelicanQueries";
import {
  PelicanAllFeaturesButton,
  PelicanEmpty,
  PelicanForbidden,
  PelicanLoadFailed,
  PelicanSignedOut,
  PelicanSkeleton,
} from "./PelicanStates";

type Navigate = (page: GlobalPage) => void;

/**
 * 鹈鹕测智（原生）：各分组的模型定时画同一只鹈鹕，在应用里的静态沙箱中对比。作品是模型写的
 * HTML，只在 PelicanFrame 的 sandbox="" 框里显示，不运行脚本、不联网（见 lib/luchikey/pelicanHtml.ts）。
 * 换号时整页重来：关掉对话框、清掉筛选。
 */
export function PelicanPage({ onNavigate }: { onNavigate: Navigate }) {
  const { signedIn, status } = useRelayAccount();
  const owner = signedIn ? (status?.user?.id ?? 0) : 0;
  return <PelicanPageView key={owner} onNavigate={onNavigate} />;
}

/** 别处（服务状态页的摘要）要求选中的分组：挂载时读一次，开着时有新请求马上换 */
function useIntentGroup(): [
  PelicanGroupFilterValue,
  (value: PelicanGroupFilterValue) => void,
] {
  const [selected, setSelected] = useState<PelicanGroupFilterValue>(
    () => takePelicanIntent()?.groupId ?? "all",
  );
  useEffect(
    () =>
      subscribePelicanIntent(() => {
        const intent = takePelicanIntent();
        if (intent) setSelected(intent.groupId ?? "all");
      }),
    [],
  );
  return [selected, setSelected];
}

function PelicanPageView({ onNavigate }: { onNavigate: Navigate }) {
  const { t } = useTranslation();
  const { signedIn, loading } = useRelayAccount();
  const queryClient = useQueryClient();
  const list = usePelicanList(signedIn);
  const [selected, setSelected] = useIntentGroup();
  const scrollRef = useRef<HTMLDivElement>(null);
  const goneRefreshed = useRef(false);

  // 刷新：重取列表、重置 404 刷新锁，并重试之前加载失败的作品正文（已经拉到的保留）
  const refreshList = useCallback(() => {
    goneRefreshed.current = false;
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.pelicanList,
      exact: true,
    });
    void queryClient.refetchQueries({
      queryKey: ["luchikey-relay", "pelican-item"],
      predicate: (query) => query.state.status === "error",
    });
  }, [queryClient]);
  // 作品过期或被移除：每次视图周期最多自动刷新一次列表（手动点「刷新」后重置）
  const onGone = useCallback(() => {
    if (goneRefreshed.current) return;
    goneRefreshed.current = true;
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.pelicanList,
      exact: true,
    });
  }, [queryClient]);
  // 「查看全部 N 个」在组尾：切过去后回到页顶，焦点放到选中的分组胶囊上（按钮本身没了）
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest === 0) return;
    const scroller = scrollRef.current;
    scroller?.scrollTo?.({ top: 0 });
    scroller
      ?.querySelector<HTMLButtonElement>('[role="group"] [aria-pressed="true"]')
      ?.focus();
  }, [focusRequest]);
  const showGroup = (groupId: number) => {
    setSelected(groupId);
    setFocusRequest((count) => count + 1);
  };
  // 网关开放了用 API Key 读取作品时，页头多一个「作品 API」说明
  const [apiOpen, setApiOpen] = useState(false);
  const apiEnabled = Boolean(list.data?.enabled && list.data.apiEnabled);

  return (
    <>
      <SheetHeader
        className="px-[30px] pt-6"
        icon={Bird}
        tone="purple"
        title={t("luchikey.pelican.title")}
        subtitle={t("luchikey.pelican.subtitle")}
        actions={
          signedIn ? (
            <div className="flex flex-wrap items-center gap-2">
              {apiEnabled && (
                <PillButton
                  variant="outline"
                  icon={Code}
                  onClick={() => setApiOpen(true)}
                >
                  {t("luchikey.pelican.api.open")}
                </PillButton>
              )}
              <PillButton
                variant="muted"
                icon={RefreshCw}
                loading={list.isFetching}
                onClick={refreshList}
              >
                {t("luchikey.pelican.refresh")}
              </PillButton>
            </div>
          ) : undefined
        }
      />
      <PelicanApiDialog
        open={apiOpen && apiEnabled}
        onClose={() => setApiOpen(false)}
        onNavigate={onNavigate}
      />
      <div
        id="main-content"
        ref={scrollRef}
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-[22px] pb-6 pe-[22px] ps-[30px] pt-[22px]">
          {!signedIn && !loading && <PelicanSignedOut />}
          {signedIn && (
            <PelicanBody
              list={list}
              selected={selected}
              onSelect={setSelected}
              onShowGroup={showGroup}
              onGone={onGone}
              onNavigate={onNavigate}
            />
          )}
        </div>
      </div>
    </>
  );
}

interface PelicanBodyProps {
  list: ReturnType<typeof usePelicanList>;
  selected: PelicanGroupFilterValue;
  onSelect: (value: PelicanGroupFilterValue) => void;
  onShowGroup: (groupId: number) => void;
  onGone: () => void;
  onNavigate: Navigate;
}

/** 列表的各种状态；重新加载失败时保留旧列表，只在上面加一条提示 */
function PelicanBody({ list, onNavigate, ...gallery }: PelicanBodyProps) {
  const { t } = useTranslation();
  const isForbidden =
    list.isError && isRelayError(list.error) && list.error.kind === "forbidden";
  const failure = list.isError ? (
    isForbidden ? (
      <PelicanForbidden onNavigate={onNavigate} />
    ) : (
      <PelicanLoadFailed
        error={list.error}
        retrying={list.isFetching}
        onRetry={() => void list.refetch()}
      />
    )
  ) : null;
  const data = list.data;
  if (isForbidden) return failure;
  if (!data) return failure ?? <PelicanSkeleton />;

  let content;
  if (!data.enabled) {
    content = (
      <PelicanEmpty
        title={t("luchikey.pelican.disabledTitle")}
        body={t("luchikey.pelican.disabledBody")}
        action={<PelicanAllFeaturesButton onNavigate={onNavigate} />}
      />
    );
  } else if (data.groups.length === 0) {
    content = (
      <PelicanEmpty
        title={t("luchikey.pelican.emptyTitle")}
        body={t("luchikey.pelican.emptyBody")}
      />
    );
  } else {
    content = <PelicanGallery data={data} {...gallery} />;
  }
  return (
    <>
      {failure}
      {content}
    </>
  );
}
