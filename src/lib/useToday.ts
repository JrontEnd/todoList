import { useSyncExternalStore } from "react";
import { todayISO } from "./dates";

function subscribe(onChange: () => void) {
  // 每分钟检查一次，跨过零点后「今天」会自动更新
  const timer = window.setInterval(onChange, 60_000);
  return () => window.clearInterval(timer);
}

/** 浏览器里的今天（YYYY-MM-DD）；服务端渲染时为 null。 */
export function useToday(): string | null {
  return useSyncExternalStore(subscribe, todayISO, () => null);
}
