import fs from 'node:fs';

const env = Object.fromEntries(
  fs
    .readFileSync('.dev.vars', 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);

const TOKEN = env.CF_API_TOKEN;
const ACCOUNT = env.CF_ACCOUNT_ID || '6d3cd439f813f08e1b9c8b8000b78b27';
const SITES = ['8984bc33d5c24c6aacbced17c385d3f5', '35822eafb474425192f099b26a8651e9'];

const d = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);

async function query(siteTag) {
  const q = `query Q($accountTag:String!,$siteTag:String!,$since:Date!,$until:Date!){viewer{accounts(filter:{accountTag:$accountTag}){rumPageloadEventsAdaptiveGroups(limit:400,orderBy:[date_ASC],filter:{siteTag:$siteTag,date_geq:$since,date_leq:$until}){count sum{visits} dimensions{date}}}}}`;
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      query: q,
      variables: { accountTag: ACCOUNT, siteTag, since: d(8), until: d(0) },
    }),
  });
  const j = await res.json();
  if (j.errors) return console.log(siteTag, 'ERR', JSON.stringify(j.errors).slice(0, 300));
  console.log(siteTag, JSON.stringify(j.data.viewer.accounts[0].rumPageloadEventsAdaptiveGroups));
}

for (const s of SITES) await query(s);