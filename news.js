const newsFeeds = {
  dashboard: [
    "https://news.google.com/rss/search?q=US%20personal%20finance%20household%20budget%20consumer%20spending%20when:1d&hl=en-US&gl=US&ceid=US:en",
    "https://news.google.com/rss/search?q=Federal%20Reserve%20rates%20consumer%20prices%20personal%20finance%20when:1d&hl=en-US&gl=US&ceid=US:en",
    "https://news.google.com/rss/search?q=US%20economy%20consumer%20confidence%20household%20finances%20when:1d&hl=en-US&gl=US&ceid=US:en",
    "https://www.bing.com/news/search?q=US+personal+finance+household+budget+consumer+spending+inflation+interest+rates&format=rss&setlang=en-US&mkt=en-US&cc=US",
    "https://www.bing.com/news/search?q=consumer+savings+household+cash+credit+latest+finance&format=rss&setlang=en-US&mkt=en-US&cc=US",
    "https://www.bing.com/news/search?q=Federal+Reserve+rates+consumer+prices+personal+finance+today&format=rss&setlang=en-US&mkt=en-US&cc=US",
    "https://www.bing.com/news/search?q=US+economy+consumer+confidence+household+finances+today&format=rss&setlang=en-US&mkt=en-US&cc=US",
  ],
  cashflow: [
    "https://news.google.com/rss/search?q=cash%20flow%20personal%20finance%20budget%20paycheck%20consumer%20spending%20when:1d&hl=en-US&gl=US&ceid=US:en",
    "https://news.google.com/rss/search?q=grocery%20gas%20rent%20utilities%20prices%20household%20budget%20when:1d&hl=en-US&gl=US&ceid=US:en",
    "https://www.bing.com/news/search?q=cash+flow+personal+finance+budget+paycheck+consumer+spending+savings&format=rss&setlang=en-US&mkt=en-US&cc=US",
    "https://www.bing.com/news/search?q=grocery+gas+rent+utilities+prices+household+budget+United+States&format=rss&setlang=en-US&mkt=en-US&cc=US",
  ],
  debts: [
    "https://news.google.com/rss/search?q=credit%20card%20debt%20interest%20rates%20APR%20consumer%20finance%20when:1d&hl=en-US&gl=US&ceid=US:en",
    "https://news.google.com/rss/search?q=debt%20payoff%20credit%20score%20statement%20date%20payment%20date%20when:1d&hl=en-US&gl=US&ceid=US:en",
    "https://www.bing.com/news/search?q=credit+card+debt+interest+rates+APR+delinquency+consumer+finance&format=rss&setlang=en-US&mkt=en-US&cc=US",
    "https://www.bing.com/news/search?q=debt+payoff+credit+score+credit+worthiness+statement+date+payment+date&format=rss&setlang=en-US&mkt=en-US&cc=US",
    "https://feeds.finance.yahoo.com/rss/2.0/headline?s=COF,JPM,V,MA,AXP&region=US&lang=en-US",
  ],
  vehicle: [
    "https://news.google.com/rss/search?q=auto%20loan%20rates%20car%20insurance%20vehicle%20ownership%20costs%20when:1d&hl=en-US&gl=US&ceid=US:en",
    "https://www.bing.com/news/search?q=auto+loan+rates+car+insurance+vehicle+ownership+costs+United+States&format=rss&setlang=en-US&mkt=en-US&cc=US",
  ],
};

// Parses names such as "2021 Honda CR-V" into { year, make, model }; returns null when the
// name does not follow the "YEAR MAKE MODEL" pattern so no model-specific lookups are made.
export function vehicleIdentity(vehicle) {
  const match = String(vehicle?.name || "").trim().replace(/\s+/g, " ").match(/^((?:19|20)\d{2}) (.+)$/);
  if (!match) return null;
  const rest = match[2];
  const twoWordMake = ["land rover", "alfa romeo", "aston martin", "rolls royce"]
    .find((make) => rest.toLowerCase().startsWith(`${make} `));
  const makeLength = twoWordMake ? twoWordMake.length : rest.indexOf(" ");
  if (makeLength < 1 || makeLength >= rest.length - 1) return null;
  return { year: match[1], make: rest.slice(0, makeLength), model: rest.slice(makeLength + 1).trim() };
}

function vehicleFeeds(vehicle) {
  const identity = vehicleIdentity(vehicle);
  if (!identity) return newsFeeds.vehicle;
  const query = `${identity.make} ${identity.model}`;
  return [
    `https://news.google.com/rss/search?q=${encodeURIComponent(`${query} recall maintenance NHTSA`)}%20when:1d&hl=en-US&gl=US&ceid=US:en`,
    `https://www.bing.com/news/search?q=${encodeURIComponent(`${query} recall maintenance ownership NHTSA`)}&format=rss&setlang=en-US&mkt=en-US&cc=US`,
    ...newsFeeds.vehicle,
  ];
}

function tabKeywords(tab, vehicle) {
  const base = keywordWeights[tab] || [];
  if (tab !== "vehicle") return base;
  const identity = vehicleIdentity(vehicle);
  return identity ? [identity.make.toLowerCase(), identity.model.toLowerCase(), ...base] : base;
}

const keywordWeights = {
  dashboard: ["inflation", "spending", "income", "saving", "household", "budget", "interest", "consumer", "prices", "cash"],
  cashflow: ["cash", "budget", "paycheck", "income", "spending", "saving", "grocery", "gas", "rent", "utilities", "prices"],
  debts: ["credit card", "debt", "apr", "interest", "delinquency", "minimum payment", "credit score", "cfpb", "fed", "rate"],
  vehicle: ["recall", "nhtsa", "maintenance", "auto loan", "insurance", "repair", "ownership", "rates"],
};

const trustedSources = /\b(nhtsa|reuters|ap|associated press|axios|bankrate|yahoo finance|consumer financial protection|federal reserve|edmunds|cars\.com)\b/i;
const maxDailyNewsItems = 16;

// The news sweep is for US households. Country-code domains other than .us
// (and a few codes commonly used as generic TLDs) mark a non-US publisher.
const genericCountryCodes = new Set(["us", "co", "io", "ai", "tv", "fm", "me", "ly"]);
const foreignHostWords = /nigeria|naija|ghana|kenya|pakistan|philippine|indonesia|malaysia|australia|canada/i;
const foreignPlaces = /\b(nigeria|nigerian|naira|lagos|abuja|ghana|ghanaian|kenya|kenyan|south africa|india|indian|rupees?|pakistan|bangladesh|philippines|filipino|indonesia|indonesian|malaysia|singapore|australia|australian|new zealand|canada|canadian|ontario|quebec|alberta|saskatchewan|british columbia|toronto|vancouver|moose jaw|britain|british|england|scotland|london|ireland|irish|sterling|europe|european|eurozone|germany|germans?|france|spain|italy|japan|japanese|china|chinese|korea|korean|mexico|brazil|bank of england|dubai|saudi|wealthsimple|globe and mail|financial post|cbc|ctv|bbc|the guardian)\b/i;
const foreignAcronyms = /\b(UK|U\.K\.|FCT|HMRC|ISA|ECB|RBI|RBA|UAE|NHS)\b/;
const usPlaces = /\b(united states|america|american|americans|federal reserve|cfpb|irs|wall street|nhtsa)\b/i;
const usAcronyms = /\b(U\.S\.?|US|USA|Fed)\b/;

function hostOf(value = "") {
  const text = String(value).trim();
  if (!text) return "";
  try {
    return new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function foreignHost(host) {
  if (!host || !host.includes(".")) return false;
  if (foreignHostWords.test(host)) return true;
  const tld = host.split(".").at(-1);
  return tld.length === 2 && !genericCountryCodes.has(tld);
}

export function isUsNewsItem(item) {
  const sourceLooksLikeDomain = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+\/?$/i.test(item.source || "");
  const hosts = [item.sourceUrl, item.url, sourceLooksLikeDomain ? item.source : ""].map(hostOf);
  if (hosts.some(foreignHost)) return false;
  const text = `${item.title} ${item.summary} ${item.source}`;
  const foreign = foreignPlaces.test(text) || foreignAcronyms.test(text);
  const american = usPlaces.test(text) || usAcronyms.test(text);
  return !foreign || american;
}

const namedEntities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// One pass, so "&amp;lt;" becomes the text "&lt;" and is never decoded twice.
function decodeEntities(value = "") {
  return String(value)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex, decimal, name) => {
      if (name) return namedEntities[name.toLowerCase()] ?? match;
      const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });
}

function withoutSuffix(text, suffix) {
  if (!suffix) return text;
  return text.toLowerCase().endsWith(suffix.toLowerCase()) ? text.slice(0, -suffix.length).trim() : text;
}

// Google News appends " - Source" to titles and uses "Title  Source" as the
// description. Drop the repeats so the card shows the headline once.
function cleanItemText(item) {
  const title = withoutSuffix(item.title, ` - ${item.source}`);
  let summary = withoutSuffix(withoutSuffix(item.summary, item.source), "-");
  if (summary === title || summary === item.title) summary = "";
  return { ...item, title, summary };
}

// RSS descriptions are HTML inside XML: decode the XML layer, drop the tags, then decode the
// HTML text (such as &nbsp;). Each layer is decoded exactly once.
function stripHtml(value = "") {
  return decodeEntities(decodeEntities(value).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function tagValue(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? stripHtml(match[1]) : "";
}

function originalUrl(link) {
  try {
    const parsed = new URL(decodeEntities(link));
    const source = parsed.searchParams.get("url");
    return source ? decodeURIComponent(source) : parsed.href;
  } catch {
    return decodeEntities(link);
  }
}

function parseRss(xml, fallbackSource = "") {
  return Array.from(String(xml).matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)).map((match) => {
    const item = match[1];
    return cleanItemText({
      title: tagValue(item, "title"),
      summary: tagValue(item, "description"),
      url: originalUrl(tagValue(item, "link")),
      source: tagValue(item, "News:Source") || tagValue(item, "source") || fallbackSource || "News",
      sourceUrl: decodeEntities(item.match(/<source\s[^>]*url="([^"]*)"/i)?.[1] || ""),
      publishedAt: tagValue(item, "pubDate"),
    });
  }).filter((item) => item.title && item.url);
}

function nhtsaDate(value) {
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(value || "")) return "";
  const [day, month, year] = value.split("/");
  return `${year}-${month}-${day}`;
}

async function fetchText(url, timeoutMs = 5500) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "FinPathDailyNews/1.0" },
    });
    if (!response.ok) return "";
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

async function recallItems(vehicle) {
  const identity = vehicleIdentity(vehicle);
  if (!identity) return [];
  const { year, make, model } = identity;
  const label = `${year} ${make} ${model}`;
  const url = `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(make)}&model=${encodeURIComponent(model)}&modelYear=${year}`;
  try {
    const text = await fetchText(url);
    if (!text) return [];
    const data = JSON.parse(text);
    if (!Array.isArray(data.results) || !data.results.length) {
      return [{
        title: `No NHTSA recalls found for ${label} today`,
        summary: "Daily safety sweep checked the NHTSA recall database. Still keep the VIN-specific owner portal in mind if service letters arrive.",
        url: "https://www.nhtsa.gov/recalls",
        source: "NHTSA",
        publishedAt: new Date().toUTCString(),
        boost: 20,
      }];
    }
    return data.results.slice(0, 3).map((recall) => ({
      title: `NHTSA recall: ${recall.Component || `${model} safety item`}`,
      summary: recall.Summary || recall.Conequence || "Review the NHTSA recall record for owner action and remedy details.",
      url: "https://www.nhtsa.gov/recalls",
      source: "NHTSA",
      publishedAt: nhtsaDate(recall.ReportReceivedDate) || new Date().toUTCString(),
      boost: 45,
    }));
  } catch {
    return [];
  }
}

function scoreItem(tab, item, today = new Date(), vehicle = null) {
  const haystack = `${item.title} ${item.summary} ${item.source}`.toLowerCase();
  let score = item.boost || 0;
  for (const keyword of tabKeywords(tab, vehicle)) {
    if (haystack.includes(keyword)) score += keyword.includes(" ") ? 12 : 7;
  }
  if (trustedSources.test(haystack)) score += 10;
  const published = Date.parse(item.publishedAt || "");
  if (Number.isFinite(published)) {
    const ageDays = Math.max(0, Math.round((today.getTime() - published) / 86400000));
    if (ageDays <= 2) score += 20;
    else if (ageDays <= 7) score += 13;
    else if (ageDays <= 30) score += 5;
    else score -= Math.min(20, Math.floor(ageDays / 30));
  }
  if (/celebrity|sports|lottery|coupon|ranking/i.test(haystack)) score -= 20;
  return score;
}

function dateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function itemDateKey(item) {
  const published = Date.parse(item.publishedAt || "");
  return Number.isFinite(published) ? dateKey(new Date(published)) : "";
}

function isoDate(value) {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function normalizeItem(tab, item, rank, today, vehicle) {
  const score = scoreItem(tab, item, today, vehicle);
  return {
    tab,
    rank,
    title: item.title.slice(0, 160),
    summary: (item.summary || "Open the source for the full update.").slice(0, 260),
    url: item.url,
    source: (item.source || "News").slice(0, 80),
    publishedAt: isoDate(item.publishedAt),
    importance: score >= 60 ? "High" : score >= 38 ? "Medium" : "Watch",
    score,
  };
}

async function fetchTabNews(tab, { vehicle, today = new Date() } = {}) {
  const feedItems = [];
  const todayKey = dateKey(today);
  if (tab === "vehicle") feedItems.push(...await recallItems(vehicle));
  for (const feed of tab === "vehicle" ? vehicleFeeds(vehicle) : newsFeeds[tab] || []) {
    try {
      const xml = await fetchText(feed);
      if (xml) feedItems.push(...parseRss(xml));
    } catch {
      // A single flaky feed should not break the daily sweep.
    }
  }

  const seen = new Set();
  return feedItems
    .map((item) => ({ ...item, score: scoreItem(tab, item, today, vehicle) }))
    .filter((item) => item.score > 15 && itemDateKey(item) === todayKey && isUsNewsItem(item) && !seen.has(item.url) && seen.add(item.url))
    .sort((left, right) => right.score - left.score)
    .slice(0, maxDailyNewsItems)
    .map((item, index) => normalizeItem(tab, item, index + 1, today, vehicle));
}

export function createNewsService(store, currentDate) {
  const refreshes = new Map();
  const tabs = ["dashboard", "cashflow", "debts", "vehicle"];

  async function refresh(tab, context = {}) {
    const today = typeof currentDate === "function" ? currentDate() : currentDate || new Date();
    const todayKey = dateKey(today);
    const key = `${tab}:${todayKey}`;
    if (!refreshes.has(key)) {
      refreshes.set(key, fetchTabNews(tab, { ...context, today })
        .then((items) => {
          store.replaceDailyNews(tab, todayKey, items);
          return items;
        })
        .finally(() => refreshes.delete(key)));
    }
    return refreshes.get(key);
  }

  async function forTab(tab, context = {}) {
    const today = typeof currentDate === "function" ? currentDate() : currentDate || new Date();
    const todayKey = dateKey(today);
    const cached = store.dailyNews(tab, todayKey);
    if (cached.length) return cached;
    return refresh(tab, context);
  }

  async function refreshAll(context = {}) {
    await Promise.all(tabs.map((tab) => refresh(tab, context)));
  }

  return { forTab, refreshAll };
}
