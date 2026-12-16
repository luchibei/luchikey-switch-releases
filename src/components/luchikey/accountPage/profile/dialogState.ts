import { useState } from "react";

/**
 * 每打开一次对话框加一。表单拿它当 key：每次打开都是一份空表单，密码、验证码不会留到下一次。
 * （只靠「关掉时 Radix 卸载内容」不够：关的动画还没放完就又打开时，里面的内容不会被卸掉。）
 */
export function useOpenGeneration(open: boolean): number {
  const [seen, setSeen] = useState({ open, generation: 0 });
  if (seen.open !== open) {
    // 在渲染时跟着 open 的变化更新（React 文档里「记住上一次渲染的信息」的写法）。不用 effect：
    // effect 要先用旧的 key 画一次，焦点落进去以后表单又被换掉
    const next = {
      open,
      generation: open ? seen.generation + 1 : seen.generation,
    };
    setSeen(next);
    return next.generation;
  }
  return seen.generation;
}

/**
 * 对话框交给里面表单的控制：`busy` 记在对话框上（请求没回来时关不掉对话框），`onClose` 直接关
 * （不经过「请求中不许关」的检查：成功以后要关）。
 */
export interface DialogControl {
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * 把一次请求的成败变成值：调用方分开处理成功和失败，失败的分支只接这次请求自己的错
 * （成功以后的关对话框、回到登录页出了问题不会被当成「请求失败」显示）。
 */
export async function attempt<T>(run: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}
