import { useTranslation } from '@hooks/useTranslation';
import { cn } from '@lib/utils';
import { useEffect, useState } from 'react';

const TREND_DAYS = 7;

interface AccountStatsData {
  total: { requests: number };
  days: Array<{ date: string; requests: number }>;
  updatedAt: string;
}

interface Props {
  /** 页面语言，避免 SSR 与客户端 hydration 不一致 */
  locale?: string;
}

/**
 * 「账户分析」面板：读取 Worker 接口 `/api/account-stats`（Cloudflare GraphQL 的
 * `workersInvocationsAdaptive`），展示 Cloudflare 账户层面的 Workers 请求量。
 *
 * 注意它统计的是「请求」而不是「访客」：包含爬虫、构建、API 调用与静态资源请求，
 * 数字通常比访问量面板大，只用来观察站点整体流量趋势。
 */
export default function AccountStats({ locale }: Props) {
  const { t } = useTranslation(locale);
  const [data, setData] = useState<AccountStatsData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    fetch(`/api/account-stats?days=${TREND_DAYS}`, { signal: controller.signal, headers: { accept: 'application/json' } })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as AccountStatsData;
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
  const maxRequests = Math.max(1, ...trend.map((point) => point.requests));
  const todayRequests = trend.length > 0 ? trend[trend.length - 1].requests : 0;
  const updatedAt = data
    ? new Date(data.updatedAt).toLocaleTimeString(locale || undefined, { hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <section className="not-prose my-6 flex flex-col gap-4 rounded-2xl border border-black/5 bg-white/40 p-5 dark:border-white/10 dark:bg-white/[0.03]">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 font-semibold text-base text-neutral-800 dark:text-neutral-100">{t('stats.account.title')}</h2>
        <span className="text-neutral-400 text-xs dark:text-neutral-500">
          {data && updatedAt ? t('stats.updated', { time: updatedAt }) : t('stats.account.source')}
        </span>
      </header>

      {failed ? (
        <p className="m-0 py-4 text-neutral-500 text-sm dark:text-neutral-400">{t('stats.unavailable')}</p>
      ) : data ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1 rounded-xl border border-black/5 bg-white/60 px-4 py-3 dark:border-white/10 dark:bg-white/5">
              <span className="text-neutral-500 text-xs dark:text-neutral-400">{t('stats.account.total')}</span>
              <span className="font-semibold text-2xl text-neutral-800 tabular-nums dark:text-neutral-100">
                {formatNumber(data.total.requests)}
              </span>
            </div>
            <div className="flex flex-col gap-1 rounded-xl border border-black/5 bg-white/60 px-4 py-3 dark:border-white/10 dark:bg-white/5">
              <span className="text-neutral-500 text-xs dark:text-neutral-400">{t('stats.account.today')}</span>
              <span className="font-semibold text-2xl text-neutral-800 tabular-nums dark:text-neutral-100">
                {formatNumber(todayRequests)}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-neutral-500 text-xs dark:text-neutral-400">
              {t('stats.account.trend', { days: String(TREND_DAYS) })}
            </span>
            <div className="flex h-24 items-end gap-1.5">
              {trend.map((point) => (
                <div key={point.date} className="group flex flex-1 flex-col items-center justify-end gap-1">
                  <span className="text-[10px] text-neutral-400 tabular-nums opacity-0 transition-opacity group-hover:opacity-100 dark:text-neutral-500">
                    {formatNumber(point.requests)}
                  </span>
                  <div
                    className={cn(
                      'w-full rounded-t bg-gradient-to-t from-sky-300/70 to-sky-400/90 transition-all dark:from-sky-500/40 dark:to-sky-300/70',
                      point.requests === 0 && 'min-h-[2px] bg-neutral-200 dark:bg-neutral-700',
                    )}
                    style={{ height: `${Math.max(4, Math.round((point.requests / maxRequests) * 100))}%` }}
                    title={`${point.date}: ${point.requests}`}
                  />
                  <span className="text-[10px] text-neutral-400 dark:text-neutral-500">{point.date.slice(5)}</span>
                </div>
              ))}
            </div>
          </div>

          <p className="m-0 text-[11px] text-neutral-400 leading-relaxed dark:text-neutral-500">{t('stats.account.hint')}</p>
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-3">
            {[0, 1].map((index) => (
              <div key={index} className="h-[74px] animate-pulse rounded-xl bg-neutral-100 dark:bg-white/5" />
            ))}
          </div>
          <span className="text-neutral-400 text-xs dark:text-neutral-500">{t('stats.loading')}</span>
        </div>
      )}
    </section>
  );
}
