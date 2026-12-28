import { useEffect, useState } from "react";
import { useLoginAgreement } from "../account/queries";
import {
  AgreementField,
  AgreementLoadFailed,
  AgreementLoading,
  readAgreedRevision,
  storeAgreedRevision,
  type AgreementRecoveryOptions,
} from "./AgreementField";

/**
 * 登录、注册前要勾选同意的协议：两个表单用同一份（网关只有这一份，网页版注册页也用它），
 * 按 revision 记住同意过哪一版。协议还没读到时不能提交；请求成功后才记下同意了哪一版，
 * 失败了下次还要再勾一次。
 */
export function useAgreementGate() {
  const query = useLoginAgreement(true);
  const agreement = query.data;
  const required = agreement?.enabled === true;
  const [agreed, setAgreed] = useState(false);

  // 同意过这一版协议的直接勾上
  useEffect(() => {
    if (agreement?.enabled && readAgreedRevision() === agreement.revision) {
      setAgreed(true);
    }
  }, [agreement]);

  return {
    query,
    agreed,
    setAgreed,
    /** 协议读到了（或站点不要求）：可以提交 */
    ready: !query.isLoading && !query.isError,
    /** 要勾还没勾 */
    missing: required && !agreed,
    remember: () => {
      if (required && agreement) storeAgreedRevision(agreement.revision);
    },
  };
}

export type AgreementGate = ReturnType<typeof useAgreementGate>;

/** 协议那一行：读取中、没读到（点了重试）、勾选框；站点不要求时什么都不显示 */
export function AgreementGateField({
  gate,
  disabled,
  attention,
  recovery,
  onAgreed,
}: {
  gate: AgreementGate;
  disabled: boolean;
  attention?: number;
  recovery?: AgreementRecoveryOptions;
  /** 勾上了：表单可以清掉「请先勾选」的提示 */
  onAgreed: () => void;
}) {
  const { query } = gate;
  if (query.isLoading) return <AgreementLoading recovery={recovery} />;
  if (query.isError) {
    return (
      <AgreementLoadFailed
        onRetry={() => void query.refetch()}
        recovery={recovery}
      />
    );
  }
  if (!query.data?.enabled) return null;
  return (
    <AgreementField
      agreement={query.data}
      checked={gate.agreed}
      disabled={disabled}
      attention={attention}
      onCheckedChange={(value) => {
        gate.setAgreed(value);
        if (value) onAgreed();
      }}
    />
  );
}
