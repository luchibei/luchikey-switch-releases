import { useCallback, useRef, useState } from "react";

export type CodeCheckState =
  | "idle"
  | "checking"
  | "valid"
  | "invalid"
  /** 没查成（断网、限流）：不拦着提交，注册时网关会再核对 */
  | "unknown";

export interface CodeCheck {
  state: CodeCheckState;
  /** 查的是哪个码（去掉了两头空白） */
  code: string;
  /** 网关说不对时的原因码，如 `PROMO_CODE_EXPIRED` */
  errorCode: string | null;
  /** 优惠码：注册后送多少美元 */
  bonusAmount: number;
}

export interface CodeCheckResult {
  valid: boolean;
  errorCode: string | null;
  bonusAmount?: number;
}

const IDLE: CodeCheck = {
  state: "idle",
  code: "",
  errorCode: null,
  bonusAmount: 0,
};

/**
 * 邀请码、优惠码离开输入框时去网关查一下。只认最后一次查的结果：查的过程中用户又改了，
 * 旧结果回来也不显示。同一个码有了结论就不再查（网关 1 分钟只让查 10 次）；没查成的
 * 下次离开输入框时再查。`run` 要是稳定的函数（模块里的），不然每次渲染都换一个。
 */
export function useCodeCheck(run: (code: string) => Promise<CodeCheckResult>) {
  const [check, setCheck] = useState<CodeCheck>(IDLE);
  const latest = useRef("");
  const seqRef = useRef(0);

  const start = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!code) {
        seqRef.current += 1;
        latest.current = "";
        setCheck(IDLE);
        return;
      }
      if (code === latest.current) return;
      const seq = ++seqRef.current;
      latest.current = code;
      setCheck({ ...IDLE, state: "checking", code });
      try {
        const result = await run(code);
        if (seqRef.current !== seq) return;
        setCheck({
          state: result.valid ? "valid" : "invalid",
          code,
          errorCode: result.errorCode,
          bonusAmount: result.bonusAmount ?? 0,
        });
      } catch {
        if (seqRef.current !== seq) return;
        latest.current = "";
        setCheck({ ...IDLE, state: "unknown", code });
      }
    },
    [run],
  );

  /** 码改了：旧结论作废 */
  const reset = useCallback(() => {
    seqRef.current += 1;
    latest.current = "";
    setCheck(IDLE);
  }, []);

  return { check, start, reset };
}
