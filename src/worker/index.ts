/**
 * Cloudflare Worker 入口。
 *
 * 站点主体是 `dist/` 里的静态资源（Astro 构建产物），由 `assets` 绑定直接响应；
 * 这个脚本只负责没有对应静态文件的 `/api/*` 请求，其它请求原样交给静态资源。
 *
 * 目前只有 `GET /api/visit-stats`：用 Cloudflare Web Analytics 的 GraphQL 接口
 * 读出访问量，供「攻略计划」页面展示。需要 Worker 上配置：
 *   - CF_API_TOKEN （Secret，只读分析权限的 API Token）
 *   - CF_ACCOUNT_ID / CF_SITE_TAG （wrangler.jsonc 里的 vars）
 */
interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  CF_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  CF_SITE_TAG?: string;
}

const GRAPHQL_ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';
const CACHE_TTL_SECONDS = 600;
const MAX_DAYS = 30;
// Cloudflare 的 RUM 数据集单次查询时间跨度上限是 13 周 2 天，这里按 90 天取「累计」
const MAX_RANGE_DAYS = 90;

interface DayPoint {
  date: string;
  pv: number;
}

interface VisitStats {
  total: { pv: number; uv: number };
  days: DayPoint[];
  updatedAt: string;
}

const VISIT_STATS_QUERY = `
  query VisitStats($accountTag: String!, $siteTag: String!, $since: Time!, $until: Time!, $dayWindow: Time!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        allTime: rumPageloadEventsAdaptiveGroups(
          limit: 1
          filter: { siteTag: $siteTag, datetime_geq: $since, datetime_leq: $until }
        ) {
          count
        }
        visitsTotal: rumPageloadEventsAdaptiveGroups(
          limit: 1
          filter: { siteTag: $siteTag, datetime_geq: $since, datetime_leq: $until }
        ) {
          sum {
            visits
          }
        }
        byDay: rumPageloadEventsAdaptiveGroups(
          limit: 40
          orderBy: [date_ASC]
          filter: { siteTag: $siteTag, datetime_geq: $dayWindow, datetime_leq: $until }
        ) {
          count
          dimensions {
            date
          }
        }
      }
    }
  }
`;

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function toIso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function fillDays(rows: DayPoint[], days: number): DayPoint[] {
  const byDate = new Map(rows.map((row) => [row.date, row.pv]));
  const today = startOfUtcDay(new Date());
  const result: DayPoint[] = [];

  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = new Date(today.getTime() - offset * 86_400_000);
    const key = day.toISOString().slice(0, 10);
    result.push({ date: key, pv: byDate.get(key) ?? 0 });
  }

  return result;
}

interface GraphqlPayload {
  data?: {
    viewer?: {
      accounts?: Array<{
        allTime?: Array<{ count: number }>;
        visitsTotal?: Array<{ sum?: { visits?: number } }>;
        byDay?: Array<{ count: number; dimensions?: { date?: string } }>;
      }>;
    };
  };
  errors?: Array<{ message?: string }>;
}

async function fetchVisitStats(env: Env, days: number): Promise<VisitStats> {
  const now = new Date();
  const dayWindow = startOfUtcDay(new Date(now.getTime() - (days - 1) * 86_400_000));

  const response = await fetch(GRAPHQL_ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.CF_API_TOKEN}`,
    },
    body: JSON.stringify({
      query: VISIT_STATS_QUERY,
      variables: {
        accountTag: env.CF_ACCOUNT_ID,
        siteTag: env.CF_SITE_TAG,
        since: toIso(new Date(now.getTime() - MAX_RANGE_DAYS * 86_400_000)),
        until: toIso(now),
        dayWindow: toIso(dayWindow),
      },
    }),
  });

  const payload = (await response.json()) as GraphqlPayload;
  const account = payload.data?.viewer?.accounts?.[0];

  if (!response.ok || payload.errors?.length || !account) {
    const reason = payload.errors?.[0]?.message ?? `Cloudflare GraphQL 请求失败（HTTP ${response.status}）`;
    throw new Error(reason);
  }

  const rows: DayPoint[] = (account.byDay ?? []).map((row) => ({
    date: row.dimensions?.date ?? '',
    pv: row.count ?? 0,
  }));

  return {
    total: {
      pv: account.allTime?.[0]?.count ?? 0,
      uv: account.visitsTotal?.[0]?.sum?.visits ?? 0,
    },
    days: fillDays(rows, days),
    updatedAt: toIso(now),
  };
}

async function handleVisitStats(request: Request, env: Env): Promise<Response> {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID || !env.CF_SITE_TAG) {
    return json(
      { error: 'not_configured', message: '访问统计尚未配置（缺少 CF_API_TOKEN / CF_ACCOUNT_ID / CF_SITE_TAG）' },
      503,
    );
  }

  const url = new URL(request.url);
  const requestedDays = Number.parseInt(url.searchParams.get('days') ?? '7', 10);
  const days = Number.isFinite(requestedDays) ? Math.min(Math.max(requestedDays, 1), MAX_DAYS) : 7;

  try {
    const stats = await fetchVisitStats(env, days);
    // 交给浏览器/CDN 缓存 10 分钟，避免每次打开页面都打 GraphQL
    return json(stats, 200, { 'cache-control': `public, max-age=${CACHE_TTL_SECONDS}` });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[visit-stats]', message);
    return json({ error: 'query_failed', message }, 502);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === '/api/visit-stats') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' });
      }
      return handleVisitStats(request, env);
    }

    if (pathname === '/api/health') {
      return json({ ok: true });
    }

    return env.ASSETS.fetch(request);
  },
};
