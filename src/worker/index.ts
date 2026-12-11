/**
 * Cloudflare Worker 入口。
 *
 * 站点主体是 `dist/` 里的静态资源（Astro 构建产物），由 `assets` 绑定直接响应；
 * 这个脚本负责 `/api/*` 请求。
 *
 * 两个数据面板（都展示在「攻略计划」页）：
 *   - GET /api/visit-stats   本站访问量。数据来自 Workers Analytics Engine（自行计数）：
 *                            浏览器每次 `astro:page-load` 上报一次 POST /api/hit，Worker 写一个数据点。
 *                            之所以不用 Cloudflare Web Analytics 的 RUM 数据：实测该站点长期不上报，
 *                            查询结果时有时无，无法作为数据源。
 *   - GET /api/account-stats Cloudflare 账户层面的 Workers 请求量（含爬虫、构建、API 调用），
 *                            用 GraphQL 的 workersInvocationsAdaptive 数据集。
 *
 * 需要在 Worker 上配置：
 *   - CF_API_TOKEN   （Secret，只读分析权限的 API Token：Account Analytics Read）
 *   - CF_ACCOUNT_ID  （wrangler.jsonc 里的 vars）
 *   - VISITS         （wrangler.jsonc 里的 analytics_engine_datasets 绑定）
 */
interface AnalyticsEngineDataset {
  writeDataPoint: (event: { blobs?: string[]; doubles?: number[]; indexes?: string[] }) => void;
}

interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  VISITS?: AnalyticsEngineDataset;
  CF_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  /** 旧版 Web Analytics 的 site tag，保留只是为了兼容旧配置，不再参与统计 */
  CF_SITE_TAG?: string;
}

const GRAPHQL_ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';
const AE_SQL_ENDPOINT = 'https://api.cloudflare.com/client/v4/accounts';
const DATASET = 'ciallo_blog_visits';
const VISIT_CACHE_SECONDS = 120;
const ACCOUNT_CACHE_SECONDS = 600;
/** 两个面板都展示近 7 天 */
const WINDOW_DAYS = 7;

interface DayPoint {
  date: string;
  pv: number;
}

interface VisitStats {
  total: { pv: number; uv: number };
  days: DayPoint[];
  updatedAt: string;
}

interface AccountStats {
  total: { requests: number };
  days: Array<{ date: string; requests: number }>;
  updatedAt: string;
}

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

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** 生成从 today-(days-1) 到 today 的连续日期（UTC），缺失的日期补 0 */
function fillDays(days: number, valueAt: (date: string) => number): DayPoint[] {
  const today = startOfUtcDay(new Date());
  const result: DayPoint[] = [];

  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const key = new Date(today.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
    result.push({ date: key, pv: valueAt(key) });
  }

  return result;
}

/** 统计脚本只认页面路径：过滤静态资源、API 与超长路径 */
function normalizePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;

  const path = raw.trim();
  if (!path.startsWith('/') || path.length > 300) return null;
  if (path.startsWith('/api/')) return null;
  if (/^\/(_astro|img|fonts|pagefind|_image|assets)\//.test(path)) return null;
  if (
    /\.(js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|json|xml|txt|webmanifest|mp3|mp4|webm)(\?|$)/i.test(path)
  ) {
    return null;
  }

  // Analytics Engine 的 index 最长 96 字节，超长路径会被拒绝写入
  return path.length > 96 ? path.slice(0, 96) : path;
}

async function handleHit(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
  }

  if (!env.VISITS) {
    return json({ error: 'not_configured', message: '缺少 VISITS 数据集绑定' }, 503);
  }

  let payload: { p?: unknown; v?: unknown } = {};
  try {
    const text = await request.text();
    if (text.length > 2_000) throw new Error('body too large');
    payload = JSON.parse(text) as { p?: unknown; v?: unknown };
  } catch {
    return json({ error: 'bad_request' }, 400);
  }

  const path = normalizePath(payload.p);
  if (!path) return json({ error: 'bad_request' }, 400);

  const visitor = typeof payload.v === 'string' ? payload.v.slice(0, 64) : '';
  // Workers 运行时在 Request 上挂了 cf 属性（国家、机房等），TS 的 DOM 类型里没有，这里就地断言
  const cf = (request as Request & { cf?: { country?: string } }).cf;
  const country = cf?.country ?? 'XX';

  env.VISITS.writeDataPoint({
    indexes: [path],
    blobs: [path, visitor, country],
    doubles: [1],
  });

  return new Response(null, { status: 204 });
}

interface AeResponse {
  data?: Array<Record<string, unknown>>;
  errors?: Array<{ message?: string }>;
}

async function runAeSql(env: Env, sql: string): Promise<Array<Record<string, unknown>>> {
  const response = await fetch(`${AE_SQL_ENDPOINT}/${env.CF_ACCOUNT_ID}/analytics_engine/sql`, {
    method: 'POST',
    headers: {
      'content-type': 'text/plain',
      authorization: `Bearer ${env.CF_API_TOKEN}`,
    },
    body: sql,
  });

  const text = await response.text();
  let payload: AeResponse | null = null;
  try {
    payload = JSON.parse(text) as AeResponse;
  } catch {
    // AE SQL 的错误响应是纯文本，解析失败时直接把原文带出去
  }

  if (!response.ok) {
    throw new Error(payload?.errors?.[0]?.message ?? (text.slice(0, 300) || `HTTP ${response.status}`));
  }

  return payload?.data ?? [];
}

/**
 * Analytics Engine SQL 的方言是 ClickHouse 子集，`count(DISTINCT ...)` 不一定可用，
 * 所以先试带 UV 的查询，失败后退回只统计浏览量的版本。
 */
async function fetchAeRows(env: Env, days: number): Promise<Array<Record<string, unknown>>> {
  const withUv = `SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, count() AS pv, count(DISTINCT blob2) AS uv
FROM ${DATASET}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
GROUP BY day
ORDER BY day`;

  try {
    return await runAeSql(env, withUv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/distinct|unknown|unsupported|not supported/i.test(message)) throw error;

    return runAeSql(
      env,
      `SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, count() AS pv
FROM ${DATASET}
WHERE timestamp > NOW() - INTERVAL '${days}' DAY
GROUP BY day
ORDER BY day`,
    );
  }
}

async function fetchVisitStats(env: Env): Promise<VisitStats> {
  const rows = await fetchAeRows(env, WINDOW_DAYS);

  const pvByDate = new Map<string, number>();
  const uvByDate = new Map<string, number>();

  for (const row of rows) {
    const date = String(row.day ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

    pvByDate.set(date, (pvByDate.get(date) ?? 0) + Number(row.pv ?? 0));
    uvByDate.set(date, (uvByDate.get(date) ?? 0) + Number(row.uv ?? 0));
  }

  const days = fillDays(WINDOW_DAYS, (date) => pvByDate.get(date) ?? 0);
  const totalPv = days.reduce((sum, point) => sum + point.pv, 0);

  // 总独立访客：整段窗口去重（按天累加会重复计算回访者），失败则退回按天累加
  let totalUv = days.reduce((sum, point) => sum + (uvByDate.get(point.date) ?? 0), 0);
  try {
    const uvRows = await runAeSql(
      env,
      `SELECT count(DISTINCT blob2) AS uv FROM ${DATASET} WHERE timestamp > NOW() - INTERVAL '${WINDOW_DAYS}' DAY`,
    );
    const distinct = Number(uvRows[0]?.uv ?? 0);
    if (Number.isFinite(distinct) && distinct > 0) totalUv = distinct;
  } catch {
    /* 数据集不支持 DISTINCT 时保持按天累加 */
  }

  return { total: { pv: totalPv, uv: totalUv }, days, updatedAt: new Date().toISOString() };
}

interface GraphqlPayload {
  data?: {
    viewer?: {
      accounts?: Array<{
        byDay?: Array<{ sum?: { requests?: number }; dimensions?: { date?: string } }>;
      }>;
    };
  };
  errors?: Array<{ message?: string }>;
}

const ACCOUNT_STATS_QUERY = `
  query AccountStats($accountTag: String!, $since: Date!, $until: Date!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        byDay: workersInvocationsAdaptive(
          limit: 100
          orderBy: [date_ASC]
          filter: { date_geq: $since, date_leq: $until }
        ) {
          sum {
            requests
          }
          dimensions {
            date
          }
        }
      }
    }
  }
`;

async function fetchAccountStats(env: Env): Promise<AccountStats> {
  const now = new Date();
  const since = new Date(now.getTime() - (WINDOW_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);

  const response = await fetch(GRAPHQL_ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.CF_API_TOKEN}`,
    },
    body: JSON.stringify({
      query: ACCOUNT_STATS_QUERY,
      variables: {
        accountTag: env.CF_ACCOUNT_ID,
        since,
        until: now.toISOString().slice(0, 10),
      },
    }),
  });

  const payload = (await response.json()) as GraphqlPayload;
  const account = payload.data?.viewer?.accounts?.[0];

  if (!response.ok || payload.errors?.length || !account) {
    const reason = payload.errors?.[0]?.message ?? `Cloudflare GraphQL 请求失败（HTTP ${response.status}）`;
    throw new Error(reason);
  }

  const requestsByDate = new Map<string, number>();
  for (const row of account.byDay ?? []) {
    const date = row.dimensions?.date ?? '';
    if (!date) continue;
    requestsByDate.set(date, (requestsByDate.get(date) ?? 0) + Number(row.sum?.requests ?? 0));
  }

  const days = fillDays(WINDOW_DAYS, (date) => requestsByDate.get(date) ?? 0);

  return {
    total: { requests: days.reduce((sum, point) => sum + point.pv, 0) },
    days: days.map((point) => ({ date: point.date, requests: point.pv })),
    updatedAt: now.toISOString(),
  };
}

function missingConfig(env: Env): string | null {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) {
    return '统计尚未配置（缺少 CF_API_TOKEN / CF_ACCOUNT_ID）';
  }
  return null;
}

async function handleVisitStats(_request: Request, env: Env): Promise<Response> {
  const missing = missingConfig(env);
  if (missing) return json({ error: 'not_configured', message: missing }, 503);

  try {
    const stats = await fetchVisitStats(env);
    return json(stats, 200, { 'cache-control': `public, max-age=${VISIT_CACHE_SECONDS}` });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[visit-stats]', message);
    return json({ error: 'query_failed', message }, 502);
  }
}

async function handleAccountStats(_request: Request, env: Env): Promise<Response> {
  const missing = missingConfig(env);
  if (missing) return json({ error: 'not_configured', message: missing }, 503);

  try {
    const stats = await fetchAccountStats(env);
    return json(stats, 200, { 'cache-control': `public, max-age=${ACCOUNT_CACHE_SECONDS}` });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[account-stats]', message);
    return json({ error: 'query_failed', message }, 502);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === '/api/hit') {
      return handleHit(request, env);
    }

    if (pathname === '/api/visit-stats') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' });
      }
      return handleVisitStats(request, env);
    }

    if (pathname === '/api/account-stats') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' });
      }
      return handleAccountStats(request, env);
    }

    if (pathname === '/api/health') {
      return json({ ok: true });
    }

    return env.ASSETS.fetch(request);
  },
};
