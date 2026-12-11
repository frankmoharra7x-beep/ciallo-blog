import { useTranslation } from '@hooks/useTranslation';
import { cn } from '@lib/utils';
import { useEffect, useState } from 'react';

const TREND_DAYS = 7;

interface DayPoint {
  date: string;
  pv: number;
}

interface VisitStatsData {
  total: { pv: number; uv: number };
  days: DayPoint[];
  updatedAt: string;
}

interface Props {
  /** 页面语言，避免 SSR 与客户端 hydration 不一致 */
  locale?: string;
}

/** 单个数字卡片 */
function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-black/5 bg-white/60 px-4 py-3 dark:border-white/10 dark:bg-white/5">
      <span className="text-neutral-500 text-xs dark:text-neutral-400">{label}</span>
      <span className="font-semibold text-2xl text-neutral-800 tabular-nums dark:text-neutral-100">{value}</span>
      {hint ? <span className="text-[11px] text-neutral-400 dark:text-neutral-500">{hint}</span> : null}
    </div>
  );
}

/**
 * 「访问数据」面板：读取 Worker 接口 `/api/visit-stats`（本站自建的 Workers Analytics Engine 计数），
 * 展示总浏览量、独立访客、今日浏览与近 7 天趋势。
 *
 * 计数流程：浏览器每次页面加载 POST `/api/hit` → Worker 写一条数据点 → 这里读出聚合结果。
 */
export default function VisitStats({ locale }: Props) {
  const { t } = useTranslation(locale);
  const [data, setData] = useState<VisitStatsData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    fetch(`/api/visit-stats?days=${TREND_DAYS}`, { signal: controller.signal, headers: { accept: 'application/json' } })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as VisitStatsData;
      })
      .then((payload) => {
        setData(payload);
        setFailed(false);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setFailed(true);
      });

    return () => controller.abort();
  }, []);

  const formatNumber = (value: number) => new Intl.NumberFormat(locale || undefined).format(value);
  const trend = data?.days ?? [];
  const maxPv = Math.max(1, ...trend.map((point) => point.pv));
  const todayPv = trend.length > 0 ? trend[trend.length - 1].pv : 0;
  const updatedAt = data
    ? new Date(data.updatedAt).toLocaleTimeString(locale || undefined, { hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <section className="not-prose my-6 flex flex-col gap-4 rounded-2xl border border-black/5 bg-white/40 p-5 dark:border-white/10 dark:bg-white/[0.03]">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 font-semibold text-base text-neutral-800 dark:text-neutral-100">{t('stats.title')}</h2>
        <span className="text-neutral-400 text-xs dark:text-neutral-500">
          {data && updatedAt ? t('stats.updated', { time: updatedAt }) : t('stats.source')}
        </span>
      </header>

      {failed ? (
        <p className="m-0 py-4 text-neutral-500 text-sm dark:text-neutral-400">{t('stats.unavailable')}</p>
      ) : data ? (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <StatCard label={t('stats.views')} value={formatNumber(data.total.pv)} />
            <StatCard label={t('stats.visitors')} value={formatNumber(data.total.uv)} />
            <StatCard label={t('stats.today')} value={formatNumber(todayPv)} />
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-neutral-500 text-xs dark:text-neutral-400">
              {t('stats.trend', { days: String(TREND_DAYS) })}
            </span>
            <div className="flex h-24 items-end gap-1.5">
              {trend.map((point) => (
                <div key={point.date} className="group flex flex-1 flex-col items-center justify-end gap-1">
                  <span className="text-[10px] text-neutral-400 tabular-nums opacity-0 transition-opacity group-hover:opacity-100 dark:text-neutral-500">
                    {formatNumber(point.pv)}
                  </span>
                  <div
                    className={cn(
                      'w-full rounded-t bg-gradient-to-t from-pink-300/70 to-pink-400/90 transition-all dark:from-pink-500/40 dark:to-pink-300/70',
                      point.pv === 0 && 'min-h-[2px] bg-neutral-200 dark:bg-neutral-700',
                    )}
                    style={{ height: `${Math.max(4, Math.round((point.pv / maxPv) * 100))}%` }}
                    title={`${point.date}: ${point.pv}`}
                  />
                  <span className="text-[10px] text-neutral-400 dark:text-neutral-500">{point.date.slice(5)}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-[74px] animate-pulse rounded-xl bg-neutral-100 dark:bg-white/5" />
            ))}
          </div>
          <span className="text-neutral-400 text-xs dark:text-neutral-500">{t('stats.loading')}</span>
        </div>
      )}
    </section>
  );
}
