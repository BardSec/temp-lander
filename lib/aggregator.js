// Feed list, relevance filters and fetch/dedupe logic.
// Shared by server.js (Docker / local dev) and scripts/build.js (static Cloudflare Pages build).
const Parser = require('rss-parser');

const parser = new Parser({
  timeout: 10000,
  headers: {
    'User-Agent': 'K12CyberNews/1.0 RSS Aggregator'
  }
});

// ── Feed sources ──────────────────────────────────────────────────────────
// `filter` controls which articles from a feed are kept:
//   'none'  – keep everything (the feed is already on-topic)
//   'k12'   – general security feed: keep only K12 stories
//   'cyber' – education feed: keep only cybersecurity stories
//   'both'  – broad feed (gov / mixed K12 + higher-ed): require a K12 term AND a cyber term
// `keepOld: true` exempts a feed from the MAX_AGE_DAYS cutoff (our own back catalog).
//
// Google News headlines end in " - Publisher", and Google matches a query word
// anywhere on the page, so its results are checked against the headline alone
// (publisher stripped) — see headline().
const GN = q => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

const FEEDS = [
  { name: 'Google News – K-12 Cybersecurity', url: GN('k12 cybersecurity school district'), filter: 'cyber' },
  { name: 'Google News – School Ransomware',   url: GN('school district ransomware data breach'), filter: 'k12' },
  { name: 'Google News – School Cyberattacks',  url: GN('"school district" OR "public schools" cyberattack OR "cyber incident" OR "network outage"'), filter: 'both' },
  { name: 'Google News – School Data Breaches', url: GN('"school district" OR "public schools" "data breach" OR hackers OR phishing'), filter: 'both' },

  // General security and public-sector outlets — keep the K12 stories
  { name: 'CISA Advisories',    url: 'https://www.cisa.gov/cybersecurity-advisories/all.xml', filter: 'k12' },
  { name: 'EdScoop',            url: 'https://edscoop.com/feed/',                       filter: 'both' },
  { name: 'StateScoop',         url: 'https://statescoop.com/feed/',                    filter: 'both' },
  { name: 'The Hacker News',    url: 'https://feeds.feedburner.com/TheHackersNews',     filter: 'k12' },
  { name: 'Cybersecurity Dive', url: 'https://www.cybersecuritydive.com/feeds/news/',   filter: 'k12' },
  { name: 'Bleeping Computer',  url: 'https://www.bleepingcomputer.com/feed/',          filter: 'k12' },
  { name: 'Dark Reading',       url: 'https://www.darkreading.com/rss.xml',             filter: 'k12' },
  { name: 'SecurityWeek',       url: 'https://feeds.feedburner.com/Securityweek',       filter: 'k12' },
  { name: 'DysruptionHub',      url: 'https://dysruptionhub.com/rss/',                  filter: 'k12' },

  // Education outlets — keep the cybersecurity stories
  { name: 'The 74 Million',              url: 'https://the74million.org/feed',                   filter: 'cyber' },
  { name: 'EdSurge',                     url: 'https://www.edsurge.com/articles_rss',            filter: 'cyber' },
  { name: 'eSchool News',                url: 'https://eschoolnews.com/feed',                    filter: 'cyber' },
  { name: 'K-12 Dive',                   url: 'https://www.k12dive.com/feeds/news/',             filter: 'cyber' },
  { name: 'The Independent – Education', url: 'http://www.independent.co.uk/news/education/rss', filter: 'cyber' },
  { name: 'Chalkbeat',                   url: 'https://www.chalkbeat.org/arc/outboundfeeds/rss/', filter: 'cyber' },
  { name: 'Education Next',              url: 'https://www.educationnext.org/feed/',             filter: 'cyber' },
  { name: 'NYT – Education',             url: 'https://www.nytimes.com/svc/collections/v1/publish/https://www.nytimes.com/section/education/rss.xml', filter: 'cyber' },

  // K12-specific security outlets — already on-topic
  { name: 'K12 SIX – Cyber Insider', url: 'https://feeds.feedburner.com/k12six/cyber-insider', filter: 'none' },
  { name: 'K12 SIX – News',          url: 'https://feeds.feedburner.com/k12six-news',          filter: 'none' },

  // Our own content — always included, whatever its age
  { name: 'EdTech IRL',                 url: 'https://www.edtechirl.com/feed',             filter: 'none', keepOld: true },
  { name: 'Zero Breach Zone (Podcast)', url: 'https://feeds.transistor.fm/zero-breach-zone', filter: 'none', keepOld: true },
];

// ── Keyword lists ─────────────────────────────────────────────────────────
// Matched on word boundaries (see buildMatcher). The old substring matching let
// "nist" match "administration" and "hack" match "Shackelford", which flooded
// the feed with general education news.

// Cybersecurity signals. No bare "threat", "patch", "password", "credential" or
// "security" — education news uses them for school safety, teacher credentials etc.
const CYBER_KEYWORDS = [
  'cybersecurity', 'cyber security', 'cyber', 'cyberattack', 'cyberattacks', 'cyber attack',
  'cyber attacks', 'cyber incident', 'cyber threat', 'cyber threats', 'cybercriminals',
  'ransomware', 'malware', 'phishing', 'smishing', 'vishing', 'data breach', 'data breaches',
  'breach', 'breached', 'hack', 'hacked', 'hacker', 'hackers', 'hacking',
  'vulnerability', 'vulnerabilities', 'exploit', 'exploited', 'zero-day',
  'incident response', 'cisa', 'mfa', 'multifactor', 'multi-factor', 'infosec',
  'intrusion', 'ddos', 'spyware', 'social engineering', 'dark web', 'data leak',
  'identity theft', 'network security', 'zero trust', 'siem', 'endpoint security',
  'security awareness', 'cyber insurance', 'student data privacy', 'data privacy',
  'ferpa', 'coppa', 'k12 six', 'powerschool', 'logins', 'stolen credentials',
  'compromised accounts', 'account takeover',
];

// K12 signals. No "university", "college" or "campus" — those stories belong on
// HiEd Security News — and no bare "district" ("district court", "District of
// Columbia"), "children" or "education" (too broad on general security feeds).
const K12_KEYWORDS = [
  'k-12', 'k12', 'k–12', 'school', 'schools', 'school district', 'school districts',
  'public schools', 'school board', 'unified school district', 'isd', 'cisd',
  'student', 'students', 'teacher', 'teachers', 'classroom', 'classrooms',
  'kindergarten', 'elementary', 'middle school', 'high school', 'superintendent',
  'edtech', 'ed tech', 'powerschool', 'infinite campus', 'schoology',
  'college board', 'student data', 'ferpa', 'coppa', 'e-rate',
];

// California-style district acronyms: LAUSD, LBUSD, SFUSD… Case-sensitive so a
// "USD" currency amount doesn't count.
const USD_DISTRICT_RE = /\b[A-Z]{1,5}USD\b/;

// University-only stories that also say "students" get caught by K12_KEYWORDS;
// a headline naming a university/college and no school is dropped.
const HIGHER_ED_HEADLINE = /\b(universit(y|ies)|college|colleges|campus)\b/i;
const K12_HEADLINE = /\b(k-12|k12|k–12|schools?|school district|isd|college board)\b/i;

function buildMatcher(keywords) {
  const escaped = keywords.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`\\b(?:${escaped.join('|')})\\b`, 'i');
}
const CYBER_RE = buildMatcher(CYBER_KEYWORDS);
const K12_RE   = buildMatcher(K12_KEYWORDS);

// Law-firm solicitations ("Attorneys Investigate…", claim sites) aren't news;
// "breach of contract" lawsuits aren't data breaches
const SOLICITATION_RE = /\bbreach of contract\b|\b(attorneys|lawyers) investigate\b|data breach investigation|\s-\s(ClassAction\.org|Claim Depot|Top Class Actions|Almeida Law Group|Federman & Sherwood)$/i;

// Headline with Google News' " - Publisher" suffix removed
function headline(item, feed) {
  const t = item.title || '';
  return feed.url.includes('news.google.com') ? t.replace(/\s+-\s+[^-]+$/, '') : t;
}

// Headline plus the start of the summary. Matching only the lead keeps out
// stories that mention a keyword in passing deep in a full-text feed.
// Google News summaries only repeat the headline and publisher, so they're skipped.
function leadText(item, feed) {
  if (feed.url.includes('news.google.com')) return headline(item, feed);
  return `${headline(item, feed)} ${(item.contentSnippet || '').slice(0, 400)}`;
}

function isK12(item, feed) {
  const lead = leadText(item, feed);
  if (!K12_RE.test(lead) && !USD_DISTRICT_RE.test(lead)) return false;
  const h = headline(item, feed);
  return !(HIGHER_ED_HEADLINE.test(h) && !K12_HEADLINE.test(h) && !USD_DISTRICT_RE.test(h));
}

const FILTERS = {
  none:  () => true,
  k12:   (item, feed) => isK12(item, feed),
  cyber: (item, feed) => CYBER_RE.test(leadText(item, feed)),
  both:  (item, feed) => isK12(item, feed) && CYBER_RE.test(leadText(item, feed)),
};

// Only pass through http(s) links — a feed could otherwise inject a
// javascript: URL that runs when a reader clicks the card.
function safeLink(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '#';
  } catch {
    return '#';
  }
}

function normalizeItem(item, feedName) {
  const link = safeLink(item.link || item.guid || '');
  return {
    title: item.title || 'Untitled',
    link,
    published: item.isoDate || item.pubDate || new Date().toISOString(),
    summary: item.contentSnippet || item.summary || '',
    source: feedName,
    guid: item.guid || (link !== '#' ? link : item.title),
  };
}

// Returns the feed's kept items, or null if the fetch failed
async function fetchFeed(feed) {
  try {
    const result = await parser.parseURL(feed.url);
    const keep = FILTERS[feed.filter] || FILTERS.none;
    return (result.items || [])
      .filter(i => keep(i, feed) && !SOLICITATION_RE.test(i.title || ''))
      .map(i => ({ ...normalizeItem(i, feed.name), keepOld: !!feed.keepOld }));
  } catch (err) {
    console.warn(`[warn] Failed to fetch "${feed.name}": ${err.message}`);
    return null;
  }
}

// Google News searches return stories years old; drop anything past this age
const MAX_AGE_DAYS = parseInt(process.env.MAX_AGE_DAYS, 10) || 365;

// Fetch every feed, filter, drop stale items, dedupe and sort newest first.
// Returns { articles, feedErrors } — feedErrors counts feeds that failed to fetch.
async function fetchAll() {
  let feedErrors = 0;
  const results = await Promise.all(FEEDS.map(f => fetchFeed(f).then(r => {
    if (r === null) { feedErrors++; return []; }
    return r;
  })));

  const cutoff = Date.now() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  const all = results.flat().filter(a => a.keepOld || !(new Date(a.published) < cutoff));

  // Deduplicate by link, then by normalized title — the same story often
  // arrives from both Google News queries plus the outlet's own feed
  const seenGuid = new Set();
  const seenTitle = new Set();
  const articles = all.filter(a => {
    const titleKey = a.title.toLowerCase().replace(/\s+-\s+[^-]+$/, '').replace(/\W+/g, ' ').trim();
    if (seenGuid.has(a.guid) || seenTitle.has(titleKey)) return false;
    seenGuid.add(a.guid);
    seenTitle.add(titleKey);
    return true;
  }).map(({ keepOld, ...a }) => a);

  articles.sort((a, b) => new Date(b.published) - new Date(a.published));
  return { articles, feedErrors };
}

const sourceNames = () => FEEDS.map(f => f.name);

module.exports = { FEEDS, fetchAll, sourceNames };
