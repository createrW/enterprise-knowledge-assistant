import { useCallback, useRef, useState } from "react";

/**
 * 提交入口的在途守卫（U7，frontend-10）。判断依据是同步更新的 ref：
 * 同一时刻的两次点击、回车加点击都只会执行一次（React 状态要等下一次渲染
 * 才更新，挡不住同一时刻的第二次触发）；pending 只用于禁用按钮。
 * @returns {[boolean, (task: () => Promise<any>) => Promise<any>]}
 */
export default function useInFlightGuard() {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const run = useCallback(async (task) => {
    if (busy.current) return undefined;
    busy.current = true;
    setPending(true);
    try {
      return await task();
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, []);
  return [pending, run];
}
