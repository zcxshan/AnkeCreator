import { useEffect } from 'react';
import { useNgaScheduleStore } from '../../store/ngaSchedulerStore';
import { useToastStore } from '../../store/toastStore';
import { executeNgaScheduleTask } from '../../utils/ngaScheduleRunner';
import { isElectron } from '../../utils/platform';

const CHECK_INTERVAL_MS = 5000;
const executingIds = new Set<string>();
let tickBusy = false;

/**
 * 全局定时发布执行器：挂载在应用根部，切换页面也持续运行。
 * 到点任务自动发送至 NGA，完成后移入历史记录。
 */
export function NgaScheduleRunner() {
  useEffect(() => {
    if (!isElectron) return;
    let stopped = false;

    const tick = async () => {
      if (stopped || tickBusy) return;
      tickBusy = true;
      try {
        const now = Date.now();
        const due = useNgaScheduleStore
          .getState()
          .tasks.filter((t) => t.publishAt <= now && !executingIds.has(t.id))
          .sort((a, b) => a.publishAt - b.publishAt);

        for (const queued of due) {
          if (stopped) break;
          if (executingIds.has(queued.id)) continue;
          // 执行前再确认任务仍存在且已到时间（期间可能被用户修改或删除）
          const current = useNgaScheduleStore.getState().tasks.find((t) => t.id === queued.id);
          if (!current || current.publishAt > Date.now()) continue;
          executingIds.add(current.id);
          try {
            const result = await executeNgaScheduleTask(current);
            useNgaScheduleStore.getState().recordResult(current, result);
            useToastStore.getState().showToast(
              result.ok
                ? `已按时发布「${current.sectionTitle}」至 NGA${result.pid ? `（pid ${result.pid}）` : ''}`
                : `按时发布「${current.sectionTitle}」失败：${result.error || '未知错误'}`,
              result.ok ? 'success' : 'error',
              { duration: result.ok ? 4000 : 6000 },
            );
          } finally {
            executingIds.delete(current.id);
          }
        }
      } finally {
        tickBusy = false;
      }
    };

    const runTick = () => {
      void tick();
    };

    runTick();
    const timer = window.setInterval(runTick, CHECK_INTERVAL_MS);
    window.addEventListener('focus', runTick);
    document.addEventListener('visibilitychange', runTick);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', runTick);
      document.removeEventListener('visibilitychange', runTick);
    };
  }, []);

  return null;
}
