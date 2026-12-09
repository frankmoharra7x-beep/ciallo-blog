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
// Web Analytics 的 RUM 数据集在 GraphQL 里只暴露最近 7 天：把 date_geq 往前推超过约 7 天，
// 查询不报错但会静默返回空数组（实测 8 天就有数据、10 天开始恒为空），所以窗口固定 7 天。
const WINDOW_DAYS = 7;
const MAX_DAYS = WINDOW_DAYS;

interface DayPoint {
  date: string;
  pv: number;
}

interface VisitStats {
  total: { pv: number; uv: number };
  days: DayPoint[];
  updatedAt: string;
}

// 注意：rumPageloadEventsAdaptiveGroups 的 adaptive 分组只认 date_geq/date_leq（Date 标量），
// 用 datetime_geq 不会报错但永远返回空数组；另外不带 dimensions 的聚合也返回空数组，
// 所以这里统一按 date 分组，总量在 Worker 里把每天的 count 累加（实测踩过这两个坑）。
const VISIT_STATS_QUERY = `
  query VisitStats($accountTag: String!, $siteTag: String!, $since: Date!, $until: Date!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        byDay: rumPageloadEventsAdaptiveGroups(
          limit: 400
          orderBy: [date_ASC]
          filter: { siteTag: $siteTag, date_geq: $since, date_leq: $until }
        ) {
          count
          sum {
            visits
          }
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

/** GraphQL 的 Date 标量只接受 YYYY-MM-DD（UTC 日期） */
function toDate(date: Date): string {
  return date.toISOString().slice(0, 10);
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
        byDay?: Array<{ count: number; sum?: { visits?: number }; dimensions?: { date?: string } }>;
      }>;
    };
  };
  errors?: Array<{ message?: string }>;
}

async function fetchVisitStats(env: Env, days: number): Promise<VisitStats> {
  const now = new Date();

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
        since: toDate(new Date(now.getTime() - (WINDOW_DAYS - 1) * 86_400_000)),
        until: toDate(now),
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

  // 总量：把窗口内每天的浏览量/访问量累加（GraphQL 不带 dimensions 的聚合会返回空数组）
  const totalPv = (account.byDay ?? []).reduce((sum, row) => sum + (row.count ?? 0), 0);
  const totalVisits = (account.byDay ?? []).reduce((sum, row) => sum + (row.sum?.visits ?? 0), 0);

  return {
    total: {
      pv: totalPv,
      uv: totalVisits,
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
