import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { createApp, nextDailyNewsRefreshDelay } from "../server.js";
import { createNewsService } from "../news.js";
import { openStore } from "../database.js";
import { createGoogleAuthentication } from "../auth.js";

const instances = [];
const folders = [];

function newApp(existingPath, authentication = false, options = {}) {
  const folder = existingPath ? null : mkdtempSync(join(tmpdir(), "finpath-"));
  if (folder) folders.push(folder);
  const dbPath = existingPath || join(folder, "test.sqlite");
  const newsProvider = options.newsProvider ?? {
    forTab: async (tab) => [{
      tab,
      rank: 1,
      title: `${tab} daily news fixture`,
      summary: "Deterministic daily news fixture for rendering tests.",
      url: "https://example.com/news",
      source: "Example",
      published_at: "2026-06-05T12:00:00.000Z",
      importance: "Watch",
      score: 20,
    }],
    refreshAll: async () => {},
  };
  // Pin the sample data to May 2026 so date-based assertions stay deterministic.
  const seedDate = options.seedDate ?? new Date("2026-05-15T12:00:00");
  const app = createApp({ dbPath, authentication, ...options, seedDate, newsProvider });
  instances.push(app);
  return { app, dbPath };
}

async function formSession(app, path) {
  const page = await request(app).get(path);
  const cookie = page.headers["set-cookie"][0].split(";")[0];
  const match = page.text.match(/name="_csrf" value="([a-f0-9]{64})"/);
  assert.ok(match, "form page issues a CSRF token");
  return { cookie, token: match[1] };
}

function attr(tag, name) {
  return tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] || "";
}

function assertModalButtonsTargetRenderedModals(html, label) {
  for (const [, target] of html.matchAll(/data-bs-target="#([^"]+)"/g)) {
    assert.match(html, new RegExp(`id="${target}"`), `${label} renders modal target #${target}`);
  }
}

function assertAlertActionsKeepTheirModalTargets(html, label) {
  for (const [tag] of html.matchAll(/<a\b(?=[^>]*data-alert-action)[^>]*>/g)) {
    const target = attr(tag, "data-alert-target");
    if (!target) continue;
    const href = attr(tag, "href");
    const localTargetExists = html.includes(`id="${target.slice(1)}"`);
    assert.ok(localTargetExists || href.endsWith(target), `${label} alert action ${href} keeps ${target}`);
  }
}

afterEach(() => {
  while (instances.length) {
    const app = instances.pop();
    app.locals.newsTimer?.stop();
    app.locals.store.close();
  }
  while (folders.length) rmSync(folders.pop(), { recursive: true, force: true });
});

describe("FinPath application", () => {
  it("schedules the daily news refresh for the next 4:00 AM local time", () => {
    assert.equal(
      nextDailyNewsRefreshDelay(new Date(2026, 5, 6, 3, 30)),
      30 * 60 * 1000,
    );
    assert.equal(
      nextDailyNewsRefreshDelay(new Date(2026, 5, 6, 4, 0)),
      0,
    );
    assert.equal(
      nextDailyNewsRefreshDelay(new Date(2026, 5, 6, 4, 1)),
      ((23 * 60) + 59) * 60 * 1000,
    );
  });

  it("repairs an old daily news schema even when a stale migration table exists", () => {
    const folder = mkdtempSync(join(tmpdir(), "finpath-repair-"));
    const dbPath = join(folder, "repair.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE daily_news_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tab TEXT NOT NULL CHECK (tab IN ('dashboard', 'cashflow', 'debts', 'vehicle')),
        date_key TEXT NOT NULL CHECK (date_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        rank INTEGER NOT NULL CHECK (rank BETWEEN 1 AND 5),
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'News',
        published_at TEXT NOT NULL DEFAULT '',
        importance TEXT NOT NULL DEFAULT 'Watch',
        score INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (tab, date_key, url)
      );
      CREATE TABLE daily_news_items_next (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tab TEXT NOT NULL CHECK (tab IN ('dashboard', 'cashflow', 'debts', 'vehicle')),
        date_key TEXT NOT NULL CHECK (date_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        rank INTEGER NOT NULL CHECK (rank BETWEEN 1 AND 50),
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'News',
        published_at TEXT NOT NULL DEFAULT '',
        importance TEXT NOT NULL DEFAULT 'Watch',
        score INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (tab, date_key, url)
      );
      INSERT INTO daily_news_items (tab, date_key, rank, title, url) VALUES ('dashboard', '2026-06-08', 1, 'Old item', 'https://example.com/old');
    `);
    db.close();

    const store = openStore(dbPath);
    const schema = store.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'daily_news_items'").get()?.sql || "";
    assert.match(schema, /rank INTEGER NOT NULL CHECK \(rank BETWEEN 1 AND 50\)/);
    store.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it("keeps daily news scoped to the current day instead of stale cached dates", async () => {
    const saved = [];
    const store = {
      dailyNews(tab, dateKey) {
        assert.equal(tab, "dashboard");
        assert.equal(dateKey, "2026-06-08");
        return [];
      },
      replaceDailyNews(tab, dateKey, items) {
        saved.push({ tab, dateKey, items });
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => ({
      ok: true,
      async text() {
        return `
          <rss><channel>
            <item>
              <title>Household budget inflation update today</title>
              <description>Consumer spending and prices moved today.</description>
              <link>https://example.com/today-${encodeURIComponent(url)}</link>
              <News:Source>Reuters</News:Source>
              <pubDate>Mon, 08 Jun 2026 08:30:00 GMT</pubDate>
            </item>
            <item>
              <title>Federal Reserve rate consumer finance update today</title>
              <description>Interest rates and household cash decisions changed today.</description>
              <link>https://example.com/rates-${encodeURIComponent(url)}</link>
              <News:Source>Federal Reserve</News:Source>
              <pubDate>Mon, 08 Jun 2026 09:30:00 GMT</pubDate>
            </item>
            <item>
              <title>Old May consumer spending story</title>
              <description>Household budget story from last month.</description>
              <link>https://example.com/may-${encodeURIComponent(url)}</link>
              <News:Source>Reuters</News:Source>
              <pubDate>Fri, 24 May 2026 08:30:00 GMT</pubDate>
            </item>
          </channel></rss>`;
      },
    });
    try {
      const news = createNewsService(store, () => new Date(2026, 5, 8, 9, 0));
      const items = await news.forTab("dashboard");
      assert.ok(items.length > 5);
      assert.ok(items.every((item) => item.publishedAt.startsWith("2026-06-08")));
      assert.ok(saved[0].items.length > 5);
      assert.equal(saved[0].dateKey, "2026-06-08");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("keeps the news sweep to US sources and cleans Google News text", async () => {
    const saved = [];
    const store = {
      dailyNews() {
        return [];
      },
      replaceDailyNews(tab, dateKey, items) {
        saved.push(...items);
      },
    };
    const googleItem = (title, source, sourceUrl, link) => `
      <item>
        <title>${title} - ${source}</title>
        <link>${link}</link>
        <description>&lt;a href="${link}"&gt;${title}&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;${source}&lt;/font&gt;</description>
        <source url="${sourceUrl}">${source}</source>
        <pubDate>Mon, 08 Jun 2026 08:30:00 GMT</pubDate>
      </item>`;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      async text() {
        return `<rss><channel>
          ${googleItem("Consumer sentiment rises as household budget prices ease", "Yahoo Finance", "https://finance.yahoo.com", "https://news.google.com/rss/articles/us-1")}
          ${googleItem("Low-Income FCT Households Rely on Loan Apps as consumer prices and budget costs rise", "https://www.nigeriahousingmarket.com/", "https://www.nigeriahousingmarket.com", "https://news.google.com/rss/articles/ng-1")}
          ${googleItem("Toy inflation challenges US household budget spending", "cwibc.co.id", "https://cwibc.co.id", "https://news.google.com/rss/articles/id-1")}
          ${googleItem("UK household budget squeeze as consumer prices climb", "Example Daily", "https://example.com", "https://news.google.com/rss/articles/uk-1")}
        </channel></rss>`;
      },
    });
    try {
      const news = createNewsService(store, () => new Date(2026, 5, 8, 9, 0));
      const items = await news.forTab("dashboard");
      assert.deepEqual(items.map((item) => item.url), ["https://news.google.com/rss/articles/us-1"]);
      assert.equal(items[0].title, "Consumer sentiment rises as household budget prices ease");
      assert.equal(items[0].source, "Yahoo Finance");
      assert.doesNotMatch(items[0].summary, /&nbsp;|Yahoo Finance/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("redirects unauthenticated dashboard requests to sign in", async () => {
    const { app } = newApp(null, {});
    const response = await request(app).get("/");

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/login?next=%2F");
    const login = await request(app).get("/login");
    assert.equal(login.status, 200);
    assert.doesNotMatch(login.text, /\$10,246\.95/);
    assert.doesNotMatch(login.text, /user@example\.com/);
    assert.match(login.text, /Google sign-in has not been configured/);
  });

  it("sends expired mutation sessions back to sign in without returning to a dead post route", async () => {
    const { app } = newApp(null, {});
    const response = await request(app).post("/bills/1/update").type("form").send({
      name: "Rent",
      category: "Home",
      amount: "1200.00",
      dueDay: "1",
      frequency: "monthly",
    });

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/login?next=%2F&error=session");
    const login = await request(app).get(response.headers.location);
    assert.match(login.text, /Your session expired before that change could be saved/);
  });

  it("creates an authenticated session only for the permitted Google email", async () => {
    const oauthClient = {
      profile: null,
      generateAuthUrl({ state }) {
        return `https://accounts.example/sign-in?state=${state}`;
      },
      async getToken() {
        return { tokens: { id_token: "verified-by-test-client" } };
      },
      async verifyIdToken() {
        return { getPayload: () => oauthClient.profile };
      },
    };
    const authentication = {
      clientId: "client-id",
      clientSecret: "client-secret",
      appBaseUrl: "http://localhost:8000",
      sessionSecret: "a-long-test-session-secret-that-never-leaves-the-server",
      oauthClient,
    };
    const { app } = newApp(null, authentication);
    const agent = request.agent(app);
    const begin = await agent.get("/auth/google");
    const state = new URL(begin.headers.location).searchParams.get("state");
    const nonceCookie = begin.headers["set-cookie"].find((entry) => entry.startsWith("finance_oauth_nonce="));
    const nonce = nonceCookie.match(/^finance_oauth_nonce=([^;]+)/)[1];

    oauthClient.profile = { sub: "google-user-id", nonce, email: "user@example.com", email_verified: true };
    const accepted = await agent.get(`/auth/google/callback?code=valid&state=${state}`);
    assert.equal(accepted.headers.location, "/");
    assert.match(accepted.headers["set-cookie"].find((entry) => entry.startsWith("finance_session=")), /HttpOnly; SameSite=Lax/);
    const dashboard = await agent.get("/");
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.text, /\$10,246\.95/);

    const deniedClient = { ...oauthClient, profile: null };
    deniedClient.verifyIdToken = async () => ({
      getPayload: () => ({ sub: "other-user", nonce, email: "other@example.com", email_verified: true }),
    });
    const deniedApp = newApp(null, { ...authentication, oauthClient: deniedClient }).app;
    const deniedAgent = request.agent(deniedApp);
    const deniedBegin = await deniedAgent.get("/auth/google");
    const deniedState = new URL(deniedBegin.headers.location).searchParams.get("state");
    const deniedNonce = deniedBegin.headers["set-cookie"].find((entry) => entry.startsWith("finance_oauth_nonce=")).match(/^finance_oauth_nonce=([^;]+)/)[1];
    deniedClient.verifyIdToken = async () => ({
      getPayload: () => ({ sub: "other-user", nonce: deniedNonce, email: "other@example.com", email_verified: true }),
    });
    const denied = await deniedAgent.get(`/auth/google/callback?code=valid&state=${deniedState}`);
    assert.equal(denied.headers.location, "/login?error=denied");
    assert.equal((await deniedAgent.get("/")).headers.location, "/login?next=%2F");
  });

  it("allows a local localhost pass without Google OAuth for VS Code development", async () => {
    const { app } = newApp(null, {
      appBaseUrl: "http://localhost:8000",
      sessionSecret: "a-long-test-session-secret-that-never-leaves-the-server",
      localPass: true,
    });

    const login = await request(app).get("/login");
    assert.equal(login.status, 200);
    assert.match(login.text, /Use localhost pass/);

    const dashboard = await request(app).get("/");
    assert.equal(dashboard.status, 200);
    assert.doesNotMatch(dashboard.text, /Google sign-in has not been configured/);

    const redirect = await request(app).get("/auth/local?next=%2Fcashflow");
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.location, "/cashflow");
  });

  it("refuses the localhost pass for non-loopback peers even when the Host header claims localhost", () => {
    const auth = createGoogleAuthentication({
      appBaseUrl: "http://localhost:8000",
      sessionSecret: "a-long-test-session-secret-that-never-leaves-the-server",
      localPass: true,
    });
    const spoofed = {
      method: "GET",
      originalUrl: "/",
      hostname: "localhost",
      headers: { host: "localhost:8000" },
      socket: { remoteAddress: "192.168.1.20" },
      query: {},
    };
    let redirectedTo = "";
    let cookieSet = false;
    const res = {
      redirect: (target) => { redirectedTo = target; },
      cookie: () => { cookieSet = true; },
    };
    let passed = false;
    auth.requireSignIn(spoofed, res, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(redirectedTo, "/login?next=%2F");

    auth.beginLogin(spoofed, res);
    assert.equal(cookieSet, false, "no local session is minted for a remote peer");
    assert.equal(redirectedTo, "/login?error=setup");

    let loopbackPassed = false;
    auth.requireSignIn({ ...spoofed, socket: { remoteAddress: "::ffff:127.0.0.1" } }, res, () => { loopbackPassed = true; });
    assert.equal(loopbackPassed, true);
  });

  it("sends already-authenticated users away from login and avoids a fresh Google round trip", async () => {
    let authRequests = 0;
    const oauthClient = {
      profile: null,
      generateAuthUrl({ state }) {
        authRequests += 1;
        return `https://accounts.example/sign-in?state=${state}`;
      },
      async getToken() {
        return { tokens: { id_token: "verified-by-test-client" } };
      },
      async verifyIdToken() {
        return { getPayload: () => oauthClient.profile };
      },
    };
    const { app } = newApp(null, {
      clientId: "client-id",
      clientSecret: "client-secret",
      appBaseUrl: "http://localhost:8000",
      sessionSecret: "a-long-test-session-secret-that-never-leaves-the-server",
      oauthClient,
    });
    const agent = request.agent(app);
    const begin = await agent.get("/auth/google?next=%2Fcashflow");
    const state = new URL(begin.headers.location).searchParams.get("state");
    const nonce = begin.headers["set-cookie"].find((entry) => entry.startsWith("finance_oauth_nonce=")).match(/^finance_oauth_nonce=([^;]+)/)[1];
    oauthClient.profile = { sub: "google-user-id", nonce, email: "user@example.com", email_verified: true };

    const accepted = await agent.get(`/auth/google/callback?code=valid&state=${state}`);
    assert.equal(accepted.headers.location, "/cashflow");
    assert.equal((await agent.get("/login?next=%2Fdebts")).headers.location, "/debts");
    assert.equal((await agent.get("/auth/google?next=%2Fvehicle")).headers.location, "/vehicle");
    assert.equal(authRequests, 1);
  });

  it("reports OAuth callback configuration failures without exposing details", async () => {
    const oauthClient = {
      generateAuthUrl({ state }) {
        return `https://accounts.example/sign-in?state=${state}`;
      },
      async getToken() {
        const error = new Error("secret response omitted");
        error.response = { data: { error: "invalid_client" } };
        throw error;
      },
    };
    const { app } = newApp(null, {
      clientId: "client-id",
      clientSecret: "client-secret",
      appBaseUrl: "http://localhost:8000",
      sessionSecret: "a-long-test-session-secret-that-never-leaves-the-server",
      oauthClient,
    });
    const agent = request.agent(app);
    const begin = await agent.get("/auth/google");
    const state = new URL(begin.headers.location).searchParams.get("state");
    const response = await agent.get(`/auth/google/callback?code=invalid&state=${state}`);
    assert.equal(response.headers.location, "/login?error=oauth_config");
    const login = await agent.get("/login?error=oauth_config");
    assert.match(login.text, /Recheck the OAuth client secret and the authorized redirect URI/);
    assert.doesNotMatch(login.text, /secret response omitted/);
  });

  it("renders the seeded command center with strict response headers", async () => {
    const { app } = newApp();
    const response = await request(app).get("/");

    assert.equal(response.status, 200);
    assert.match(response.text, /May 2026/);
    assert.match(response.text, /Focus \/ [A-Z][a-z]+ 2026/);
    assert.match(response.text, /<section class="kpi-strip feature-first"/);
    assert.match(response.text, /Log a payment/);
    assert.match(response.text, /Update salary or spend/);
    assert.doesNotMatch(response.text, /Focus is scoped to this statement month/);
    assert.match(response.text, /<details class="panel smart-briefing collapsible-panel"/);
    assert.match(response.text, /queued focus signals/);
    assert.match(response.text, /<details class="panel daily-news collapsible-panel">/);
    assert.ok(response.text.indexOf('id="monthFocusTitle"') < response.text.indexOf("Worth a look"), "smart briefing appears below the month header");
    assert.ok(response.text.indexOf("Worth a look") < response.text.indexOf("News headlines"), "daily news follows smart briefing");
    assert.match(response.text, /Month Captures/);
    assert.match(response.text, /<details class="panel collapsible-panel month-captures-card">/);
    assert.match(response.text, /<details class="panel collapsible-panel statement-card">/);
    const kpiStrip = response.text.match(/<section class="kpi-strip[^"]*"[^>]*>([\s\S]*?)<\/section>/);
    assert.ok(kpiStrip);
    for (const label of ["Cash on hand", "Income", "Monthly bills", "Cash after bills", "Spare monthly", "Total debt"]) {
      assert.match(kpiStrip[1], new RegExp(label));
    }
    const focusMain = response.text.match(/<div class="content-main">([\s\S]*?)<aside class="content-rail focus-rail"/);
    assert.ok(focusMain);
    assert.match(focusMain[1], /month-captures-card/);
    assert.doesNotMatch(focusMain[1], /Shape the future|one payment at a time/);
    const capturesCard = focusMain[1].match(/<details class="panel collapsible-panel month-captures-card">([\s\S]*?)<\/details>/);
    assert.ok(capturesCard);
    assert.match(capturesCard[1], /<summary>[\s\S]*class="trend-summary"/);
    assert.match(capturesCard[1], /class="collapsible-body"[\s\S]*class="month-change-list"/);
    assert.match(capturesCard[1], /class="collapsible-body"[\s\S]*class="capture-list"/);
    assert.match(response.text, /<section class="statement-grid"[^>]*>\s*<details class="panel collapsible-panel statement-card">/);
    assert.doesNotMatch(response.text, /<h1>Focus<\/h1>/);
    assert.match(response.text, /Snapshot archive/);
    assert.match(response.text, /Income and bill breakdown/);
    assert.match(response.text, /donut-slice/);
    assert.match(response.text, /stroke="#c5d8ca"/);
    assert.match(response.text, /Balance by account/);
    assert.match(response.text, /utilization/);
    assert.match(response.text, /53\.5% utilization/);
    assert.match(response.text, /Rent/);
    assert.doesNotMatch(response.text, /Mortgage/);
    assert.match(response.text, /\$10,246\.95/);
    assert.match(response.text, /2023 Honda CR-V/);
    assert.equal(response.headers["x-content-type-options"], "nosniff");
    assert.equal(response.headers["x-frame-options"], "DENY");
    assert.match(response.headers["content-security-policy"], /default-src 'self'/);
    assert.match(response.headers["content-security-policy"], /form-action 'self'/);
    assert.doesNotMatch(response.headers["content-security-policy"], /unsafe-inline/);
  });

  it("puts Focus essentials first and moves briefing/news after the vehicle track", async () => {
    const { app } = newApp();
    const response = await request(app).get("/");

    const at = (text) => response.text.indexOf(text);
    assert.match(response.text, /class="page-title focus-title"/);
    assert.match(response.text, /class="content-layout focus-layout"/);
    assert.doesNotMatch(response.text, /class="month-focus panel"/);
    assert.ok(at('id="monthFocusTitle"') < at('class="kpi-strip feature-first"'), "month header comes first");
    assert.ok(at('class="kpi-strip feature-first"') < at("Income and bill breakdown"), "key numbers sit above the detail panels");
    assert.ok(at("Recurring bill tracker") < at('class="content-rail focus-rail"'), "bill tracker lives in the main column");
    assert.ok(at('class="content-rail focus-rail"') < at("Bills due this month"), "due-date radar leads the side rail");
    assert.ok(at("Bills due this month") < at("Car loan"));
    assert.ok(at("Car loan") < at("Worth a look"), "briefing follows the main layout");
    assert.ok(at("Worth a look") < at("News headlines"));
    assert.match(response.text, /Car loan \/ 2030/);
    assert.match(response.text, /href="\/vehicle\?month=\d{4}-\d{2}#vehicleProfileModal"/);
    assert.ok(response.text.indexOf('class="month-tabs"') < response.text.indexOf('class="focus-actions"'));
    const ownershipTrack = response.text.match(/<section class="panel vehicle-track-card">([\s\S]*?)<\/section>/);
    assert.ok(ownershipTrack);
    assert.doesNotMatch(ownershipTrack[1], /<img\b/i);
  });

  it("uses the latest captured prior-month income for the allocation when the focused month is uncaptured", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-10-18T12:00:00") });
    app.locals.store.saveMonthlyStatement({
      monthKey: "2026-10",
      previousBalanceCents: 0,
      incomeCents: 0,
      vehicleBalanceCents: 0,
      vehicleBalanceAsOf: "2026-10-01",
      vehiclePaymentCents: 0,
      note: "",
    });
    const response = await request(app).get("/?month=2026-10");

    assert.match(response.text, /Showing May 2026 income until October 2026 is captured\./);
    assert.match(response.text, /<strong>\$5,850\.00<\/strong>\s*<span>Previous month<\/span>/);
    assert.match(response.text, /Spare monthly \(est\.\)/);
    assert.match(response.text, /Estimate using May 2026 income; positive amount is available for extra debt payoff\./);
    assert.doesNotMatch(response.text, /<strong>\$0\.00<\/strong>\s*<span>Previous month<\/span>/);
  });

  it("saves dashboard component settings and refreshes with optional sections hidden", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/");

    const saved = await request(app).post("/settings/components").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      tab: "dashboard",
      focusMonth: "2026-05",
      components: ["vehicle"],
    });

    assert.equal(saved.status, 302);
    assert.equal(saved.headers.location, "/?month=2026-05");
    assert.equal(app.locals.store.setting("components.dashboard"), "vehicle");

    const response = await request(app).get("/?month=2026-05");
    assert.match(response.text, /Bills due this month/);
    assert.match(response.text, /Recurring bill tracker/);
    assert.match(response.text, /Car loan/);
    assert.doesNotMatch(response.text, /Shape the future/);
    assert.doesNotMatch(response.text, /Debt balances/);
  });

  it("renders component settings on every main tab", async () => {
    const { app } = newApp();

    for (const path of ["/", "/debts", "/cashflow", "/vehicle"]) {
      const response = await request(app).get(path);
      assert.equal(response.status, 200);
      assert.match(response.text, /id="componentSettingsModal"/);
      assert.match(response.text, /Choose what to show/);
      assert.match(response.text, /action="\/settings\/components"/);
    }
  });

  it("renders working modal and smart-alert button targets across app pages", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-05-23T12:00:00") });

    for (const path of ["/", "/debts?month=2026-05", "/cashflow?month=2026-05", "/vehicle?month=2026-05"]) {
      const response = await request(app).get(path);
      assert.equal(response.status, 200, `${path} renders`);
      assertModalButtonsTargetRenderedModals(response.text, path);
      assertAlertActionsKeepTheirModalTargets(response.text, path);
    }
  });

  it("links the See bills alert to the expandable upcoming bills panel", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-05-20T12:00:00") });
    for (const debt of app.locals.store.debts()) {
      for (let day = 1; day <= 31; day += 1) {
        const date = `2026-05-${String(day).padStart(2, "0")}`;
        app.locals.store.dismissSmartAlert(`due-${debt.id}-${date}`);
        app.locals.store.dismissSmartAlert(`close-${debt.id}-${date}`);
      }
    }
    const response = await request(app).get("/?month=2026-05");

    assert.equal(response.status, 200);
    assert.match(response.text, /id="upcomingBills"/);
    assert.match(response.text, /data-alert-label="See bills"/);
    assert.match(response.text, /data-alert-target="#upcomingBills"/);
    assert.match(response.text, /href="\/\?month=2026-05#upcomingBills"[^>]*>[\s\S]*See bills<\/a>/);
    assert.match(response.text, /action="\/bills\/5\/status"[\s\S]*<button class="mini-button success" type="submit">[\s\S]*Mark paid<\/button>/);
  });

  it("prompts for a monthly statement when the calendar moves to a new month", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-01T12:00:00") });
    const response = await request(app).get("/");

    assert.equal(response.status, 200);
    assert.match(response.text, /June 2026/);
    assert.match(response.text, /data-auto-open-modal/);
    assert.match(response.text, /Capture June 2026/);
  });

  it("marks focused backlog month bills as past due instead of due today", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-04T12:00:00") });
    const response = await request(app).get("/?month=2026-05");

    assert.equal(response.status, 200);
    assert.match(response.text, /May 2026/);
    assert.match(response.text, /bill-chip passed">Past due/);
    assert.match(response.text, /id="billDueModal"/);
    assert.match(response.text, /Ignore for now/);
    assert.match(response.text, /Mark paid/);
    assert.doesNotMatch(response.text, /Due today/);
  });

  it("allows clearing a bill that was mistakenly marked paid", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-04T12:00:00") });
    const session = await formSession(app, "/?month=2026-05");
    const bill = app.locals.store.bills()[0];

    await request(app).post(`/bills/${bill.id}/status`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-05",
      status: "paid",
      paidAt: "2026-06-04",
    }).expect(302);

    let response = await request(app).get("/?month=2026-05");
    assert.match(response.text, /bill-chip paid">Paid/);

    await request(app).post(`/bills/${bill.id}/status`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-05",
      status: "unpaid",
    }).expect(302);

    response = await request(app).get("/?month=2026-05");
    assert.doesNotMatch(response.text, /bill-chip paid">Paid/);
    assert.doesNotMatch(response.text, /upcoming-row paid-row/);
  });

  it("snoozes ignored bill prompts for 24 hours and remembers paid bills", async () => {
    let now = new Date("2026-06-04T12:00:00");
    const { app } = newApp(null, false, { currentDate: () => now });
    const session = await formSession(app, "/?month=2026-05");
    let response = await request(app).get("/?month=2026-05");
    const promptedName = response.text.match(/<h2 id="billDueTitle">([^<]+)<\/h2>/)?.[1];
    assert.ok(promptedName);
    const promptedBill = app.locals.store.bills().find((bill) => bill.name === promptedName);
    assert.ok(promptedBill);

    await request(app).post(`/bills/${promptedBill.id}/status`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-05",
      status: "ignored",
    }).expect(302);

    response = await request(app).get("/?month=2026-05");
    assert.doesNotMatch(response.text, new RegExp(`<h2 id="billDueTitle">${promptedName}</h2>`));
    assert.match(response.text, /bill-chip passed">Past due/);

    now = new Date("2026-06-05T12:01:00");
    response = await request(app).get("/?month=2026-05");
    assert.match(response.text, new RegExp(`<h2 id="billDueTitle">${promptedName}</h2>`));

    await request(app).post(`/bills/${promptedBill.id}/status`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-05",
      status: "paid",
      paidAt: "2026-06-04",
    }).expect(302);

    response = await request(app).get("/?month=2026-05");
    assert.match(response.text, /bill-chip paid">Paid/);
    assert.match(response.text, /upcoming-row paid-row/);
    assert.doesNotMatch(response.text, new RegExp(`<h2 id="billDueTitle">${promptedName}</h2>`));
  });

  it("renders Debt month KPIs without the old snowball heading", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-05-29T12:00:00") });
    const session = await formSession(app, "/debts");
    const citizens = app.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");

    await request(app).post("/debts/payments").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      accountId: String(citizens.id),
      amount: "49.70",
      paymentDate: "2026-05-23",
      note: "Debt KPI",
    }).expect(302);

    const response = await request(app).get("/debts?month=2026-05");
    assert.match(response.text, /Debt position/);
    assert.match(response.text, /data-month-focus/);
    assert.match(response.text, /type="month"/);
    assert.match(response.text, /May 2026 paid/);
    assert.match(response.text, /\$49\.70/);
    assert.match(response.text, /Highest paid/);
    assert.match(response.text, /Discover it Cash Back/);
    assert.doesNotMatch(response.text, /Average payment/);
    assert.match(response.text, /Payoff Priority/);
    assert.match(response.text, /class="panel collapsible-panel payoff-priority-card" open/);
    assert.match(response.text, /Highest APR first/);
    assert.match(response.text, /29\.95% APR/);
    assert.match(response.text, /24\.49% APR/);
    const priorityList = response.text.match(/<ol class="snowball">([\s\S]*?)<\/ol>/)?.[1] || "";
    assert.ok(priorityList.indexOf("Target Circle Card") < priorityList.indexOf("Chase Freedom Unlimited"), "highest APR debt appears before lower APR debt");
    assert.match(priorityList, /<progress class="motion-progress snowball-progress"[^>]*value="61230" max="150000">40\.8%<\/progress>/);
    assert.match(priorityList, /14\.3% of largest balance \/ 40\.8% utilization/);
    assert.doesNotMatch(response.text, /Target Progress/);
    assert.match(response.text, /Record a payoff move/);
    assert.equal((response.text.match(/Record a payoff move/g) || []).length, 1);
    const payoffCreditList = response.text.match(/class="micro-progress-list payoff-credit-list"[\s\S]*?<\/div>/)?.[0] || "";
    assert.match(payoffCreditList, /class="payoff-credit-row"/);
    assert.match(payoffCreditList, /class="motion-progress debt-radar-progress debt-credit-progress"[^>]*value="61230" max="150000"/);
    assert.match(payoffCreditList, /ceiling/);
    assert.match(response.text, /Highest APR/);
    assert.match(response.text, /Interest rates/);
    assert.match(response.text, /data-animated-progress/);
    assert.match(response.text, /Bar length compares each APR with the highest rate across your accounts/);
    assert.match(response.text, /Long bar/);
    assert.match(response.text, /APR first/);
    assert.doesNotMatch(response.text, /High util/);
    const highestAprIndex = response.text.indexOf('value="29.95" max="29.95">29.95% APR');
    const nextAprIndex = response.text.indexOf('value="24.49" max="29.95">24.49% APR');
    assert.ok(highestAprIndex >= 0 && highestAprIndex < nextAprIndex, "highest APR account appears first in Interest rates");
    const payoffPriorityItems = response.text.match(/<ol class="snowball">([\s\S]*?)<\/ol>/)?.[1].match(/<li>/g)?.length || 0;
    const aprRadarItems = response.text.match(/class="motion-progress debt-radar-progress"/g)?.length || 0;
    assert.equal(aprRadarItems, payoffPriorityItems, "Interest rates shows every debt account");
    assert.match(response.text, /utilization/);
    assert.match(response.text, /53\.5% util/);
    assert.match(response.text, /id="debtPaymentModal"/);
    assert.match(response.text, /Log a recommended payment/);
    assert.match(response.text, /statement closes day/);
    assert.match(response.text, /data-label="Account"/);
    assert.match(response.text, /data-label="Type"/);
    assert.match(response.text, /class="table-header debt-ledger-header" aria-hidden="true"><span>Account<\/span><span>Type<\/span><span>Date<\/span><span>Amount<\/span><span>Action<\/span>/);
    assert.match(response.text, /class="panel collapsible-panel table-panel debt-ledger-panel" open/);
    assert.match(response.text, /class="collapse-indicator"><span class="ui-icon icon-add"/);
    assert.doesNotMatch(response.text, /Card alerts/);
    assert.doesNotMatch(response.text, /Full target/);
    assert.doesNotMatch(response.text, /needs a current balance check/);
    assert.match(response.text, /Discover it Cash Back details/);
    assert.doesNotMatch(response.text, /Paid all time/);
    assert.doesNotMatch(response.text, /Balance checks/);
    assert.doesNotMatch(response.text, /<h2>[^<]*Snowball/, "the old snowball heading stays retired");
    assert.match(response.text, /id="payoffPlanner" data-payoff-root/);
    assert.match(response.text, /data-payoff-strategy="avalanche" aria-pressed="true"/);
    assert.match(response.text, /data-payoff-strategy="snowball" aria-pressed="false"/);
  });

  it("prompts for due debt payments and records them as paid", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-09T12:00:00") });
    const session = await formSession(app, "/debts?month=2026-06");
    const citizens = app.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");
    let response = await request(app).get("/debts?month=2026-06");

    assert.match(response.text, /id="debtDueModal"/);
    assert.match(response.text, /Discover it Cash Back/);

    await request(app).post("/debts/payments").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      focusMonth: "2026-06",
      accountId: String(citizens.id),
      amount: "25.00",
      paymentDate: "2026-06-09",
      note: "Due-date payment capture",
    }).expect(302);

    response = await request(app).get("/debts?month=2026-06");
    assert.doesNotMatch(response.text, /id="debtDueModal"/);
  });

  it("persists dismissed smart notifications across refreshes and tabs", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-09T12:00:00") });
    const session = await formSession(app, "/debts?month=2026-06");
    const citizens = app.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");
    const alertId = `due-${citizens.id}-2026-06-09`;

    let response = await request(app).get("/debts?month=2026-06");
    assert.match(response.text, new RegExp(`data-alert-id="${alertId}"`));

    await request(app).post(`/alerts/${alertId}/dismiss`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
    }).expect(200);

    response = await request(app).get("/debts?month=2026-06");
    assert.doesNotMatch(response.text, new RegExp(`data-alert-id="${alertId}"`));

    const dashboard = await request(app).get("/?month=2026-06");
    assert.doesNotMatch(dashboard.text, new RegExp(`data-alert-id="${alertId}"`));
  });

  it("sets up payday, celebrates on payday, and captures income", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-30T12:00:00") });
    const session = await formSession(app, "/cashflow?month=2026-06");

    let response = await request(app).get("/cashflow?month=2026-06");
    assert.match(response.text, /id="incomeSetupModal"/);
    assert.match(response.text, /last workday/);
    assert.match(response.text, /Cashflow alerts/);
    assert.match(response.text, /<details class="panel smart-briefing collapsible-panel"/);
    assert.match(response.text, /queued cashflow signals/);
    assert.ok(response.text.indexOf("Spending history") < response.text.indexOf("Cashflow alerts"), "cashflow intelligence appears below spending history");
    assert.ok(response.text.indexOf("Cashflow alerts") < response.text.indexOf("News headlines"), "daily news follows cashflow intelligence");
    assert.match(response.text, /Set your payday rhythm/);
    assert.match(response.text, /data-smart-alert/);

    await request(app).post("/cashflow/settings/income").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-06",
      frequency: "monthly",
      payDay: "31",
    }).expect(302);

    response = await request(app).get("/cashflow?month=2026-06");
    assert.match(response.text, /id="paydayModal"/);
    assert.match(response.text, /Update income date/);
    assert.match(response.text, /Payday is today/);
    assert.doesNotMatch(response.text, /Evening capture habit/);
    assert.match(response.text, /id="incomeSetupModal"/);
    assert.doesNotMatch(response.text, /id="incomeSetupModal" tabindex="-1" aria-labelledby="incomeSetupTitle" aria-hidden="true" data-auto-open-modal/);
    assert.match(response.text, /Payday: log your pay/);
    assert.match(response.text, /confetti-burst/);

    await request(app).post("/cashflow/income/payday").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-06",
      label: "Monthly paycheck",
      amount: "7100.00",
      entryDate: "2026-06-30",
      note: "Payday capture",
    }).expect(302);

    response = await request(app).get("/cashflow?month=2026-06");
    assert.match(response.text, /id="paydayModal"/);
    assert.match(response.text, /Income is already captured for June 2026/);
    assert.doesNotMatch(response.text, /action="\/cashflow\/income\/payday"/);
    assert.doesNotMatch(response.text, /Capture paycheck/);
    assert.match(response.text, /\$7,100\.00/);
  });

  it("shows payday hurray without the capture form when monthly income is already logged", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-30T12:00:00") });
    const session = await formSession(app, "/cashflow?month=2026-06");

    await request(app).post("/cashflow/settings/income").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-06",
      frequency: "monthly",
      payDay: "31",
    }).expect(302);

    await request(app).post("/cashflow/income").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      label: "Monthly salary",
      amount: "7100.00",
      entryDate: "2026-06-01",
      note: "Salary already captured",
    }).expect(302);

    const response = await request(app).get("/cashflow?month=2026-06");
    assert.match(response.text, /id="paydayModal"/);
    assert.match(response.text, /Income is already captured for June 2026/);
    assert.doesNotMatch(response.text, /action="\/cashflow\/income\/payday"/);
    assert.doesNotMatch(response.text, /Capture paycheck/);

    await request(app).post("/cashflow/income/payday/dismiss").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-06",
    }).expect(200);

    const dismissed = await request(app).get("/cashflow?month=2026-06");
    assert.doesNotMatch(dismissed.text, /id="paydayModal"/);
  });

  it("sets up and captures due vehicle payments", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-04T12:00:00") });
    const session = await formSession(app, "/vehicle?month=2026-06");

    let response = await request(app).get("/vehicle?month=2026-06");
    assert.match(response.text, /id="vehicleSetupModal"/);
    assert.match(response.text, /Vehicle alerts/);
    assert.match(response.text, /Set the 2023 Honda CR-V EX AWD due date/);
    assert.match(response.text, /data-smart-alert/);

    await request(app).post("/vehicle/settings/payment").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-06",
      paymentDay: "4",
    }).expect(302);

    response = await request(app).get("/vehicle?month=2026-06");
    assert.match(response.text, /id="vehicleDueModal"/);
    assert.match(response.text, /2023 Honda CR-V EX AWD payment due today/);
    assert.doesNotMatch(response.text, /Pre-schedule the car payment/);

    await request(app).post("/vehicle/payments/due").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      focusMonth: "2026-06",
      amount: "462.18",
      paymentDate: "2026-06-04",
      principal: "0.00",
      note: "Due-date vehicle payment capture",
    }).expect(302);

    response = await request(app).get("/vehicle?month=2026-06");
    assert.doesNotMatch(response.text, /id="vehicleDueModal"/);
    assert.match(response.text, /Due-date vehicle payment capture/);
  });

  it("stores configurable vehicle, warranty, service, and contract details", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-05T12:00:00") });
    const session = await formSession(app, "/vehicle?month=2026-06");

    await request(app).post("/vehicle/profile").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      financedModel: "2025 Example Crossover",
      vin: "EXAMPLEVIN12345678",
      amountBorrowed: "52288.56",
      apr: "3.90",
      loanTermMonths: "72",
      monthlyPayment: "462.18",
      maturityDate: "2031-04-16",
      scheduledInterest: "6440.40",
      serviceContract: "3995.00",
      gapInsurance: "1195.00",
      glasscoat: "1495.00",
      keyReplacement: "395.00",
      serviceContractProvider: "Example Vehicle Services",
      serviceContractObligor: "Example Contract Company",
      serviceContractPlan: "Diamond",
      serviceContractDeductible: "100.00",
      serviceContractContractDate: "2025-04-16",
      serviceContractPlainEnglish: "Example service contract runs 120 months or 100,000 miles with a $100 deductible per visit.",
      gapProvider: "Still need provider details",
      gapPlainEnglish: "GAP provider details still need to be confirmed before deciding whether to keep it.",
      keyProvider: "Example Key Coverage",
      keyContractDate: "2025-04-16",
      keyPlan: "5-year Standard",
      keyVehicleType: "New Vehicle",
      keyRoadsidePhone: "(888) 822-6922",
      keyAdminPhone: "(800) 346-6469",
      keyPlainEnglish: "Covers lost or damaged key replacement for 5 years, likely with luxury-level coverage.",
      glasscoatProvider: "Example Paint Protection Provider",
      glasscoatAppliedDate: "2025-04-16",
      glasscoatApplicationMileage: "25",
      glasscoatWarrantyNumber: "EXAMPLE-PROTECTION-01",
      glasscoatPlainEnglish: "Paint and interior protection warranty; not insurance and not normal dents or collision damage.",
      currentMileage: "58500",
      mileageAsOf: "2026-06-05",
      basicWarrantyYears: "4",
      warrantyMiles: "60000",
      warrantyEndDate: "2026-08-30",
      powertrainWarrantyYears: "6",
      powertrainMiles: "70000",
      powertrainEndDate: "2031-06-01",
      serviceContractYears: "10",
      serviceContractMiles: "100000",
      nextServiceDate: "2026-06-20",
      nextServiceMileage: "59000",
      nextServiceCost: "249.99",
      coveredUntilNote: "Oil change covered; tire rotation not covered.",
      contractPlainEnglish: "No prepayment penalty; late fee after 10 days; full coverage insurance required.",
    }).expect(302);

    const profile = app.locals.store.vehicleProfile();
    assert.equal(profile.current_mileage, 58500);
    assert.equal(profile.next_service_cost_cents, 24999);
    assert.equal(profile.amount_borrowed_cents, 5228856);
    assert.equal(profile.service_contract_miles, 100000);
    assert.equal(profile.vin, "EXAMPLEVIN12345678");
    assert.equal(profile.service_contract_provider, "Example Vehicle Services");
    assert.equal(profile.service_contract_deductible_cents, 10000);
    assert.equal(profile.key_provider, "Example Key Coverage");
    assert.equal(profile.key_plan, "5-year Standard");
    assert.equal(profile.glasscoat_provider, "Example Paint Protection Provider");
    assert.equal(profile.glasscoat_warranty_number, "EXAMPLE-PROTECTION-01");
    assert.equal(profile.glasscoat_application_mileage, 25);
    assert.equal(profile.gap_provider, "Still need provider details");
    assert.equal(profile.service_contract_cents + profile.gap_insurance_cents + profile.glasscoat_cents + profile.key_replacement_cents, 708000);
    assert.equal(app.locals.store.vehicle().monthly_payment_cents, 46218);

    const response = await request(app).get("/vehicle?month=2026-06");
    assert.match(response.text, /Warranty &amp; service/);
    assert.match(response.text, /Update mileage/);
    assert.match(response.text, /id="vehicleMileageModal"/);
    assert.match(response.text, /<details class="panel smart-briefing collapsible-panel"/);
    assert.match(response.text, /queued ownership signals/);
    assert.match(response.text, /1,500 miles left/);
    assert.match(response.text, /\$249\.99 estimated out-of-pocket/);
    assert.match(response.text, /No prepayment penalty/);
    assert.match(response.text, /Amount borrowed/);
    assert.match(response.text, /\$52,288\.56 at 3\.90% APR/);
    assert.match(response.text, /\$7,080\.00 add-ons/);
    assert.match(response.text, /VIN EXAMPLEVIN12345678/);
    assert.match(response.text, /Example Vehicle Services/);
    assert.match(response.text, /Example Contract Company/);
    assert.match(response.text, /Example Key Coverage/);
    assert.match(response.text, /5-year Standard/);
    assert.match(response.text, /Example Paint Protection Provider/);
    assert.match(response.text, /EXAMPLE-PROTECTION-01/);
    assert.match(response.text, /Still need provider details/);
    assert.match(response.text, /data-bs-target="#vehicleProfileModal"/);
    assert.match(response.text, /contract-action/);
    assert.match(response.text, /10 years \/ 100,000 miles/);
    assert.match(response.text, /Add-on Reduction Review/);
    assert.match(response.text, /What to ask about removing/);
    assert.match(response.text, /Optional products may be cancellable/);
    assert.match(response.text, /compare payoff to actual cash value before keeping it/);
    assert.match(response.text, /Paint protection/);
    assert.match(response.text, /Key replacement/);
    assert.match(response.text, /2025 Example Crossover service due in 15 days/);

    const dashboard = await request(app).get("/?month=2026-06");
    assert.match(dashboard.text, /Car loan \/ 2031/);
    assert.match(dashboard.text, /2025 Example Crossover/);
    const vehicleOverview = response.text.match(/<section class="panel vehicle-overview">([\s\S]*?)<\/section>/);
    assert.ok(vehicleOverview);
    assert.doesNotMatch(vehicleOverview[1], /<img\b/i);

    const mileageResponse = await request(app).post("/vehicle/mileage").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      focusMonth: "2026-06",
      currentMileage: "59250",
      mileageAsOf: "2026-06-10",
    });
    assert.equal(mileageResponse.status, 302);
    assert.equal(mileageResponse.headers.location, "/vehicle?month=2026-06&saved=1");
    const updatedProfile = app.locals.store.vehicleProfile();
    assert.equal(updatedProfile.current_mileage, 59250);
    assert.equal(updatedProfile.mileage_as_of, "2026-06-10");
  });

  it("saves a monthly statement and updates the focused command center month", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-01T12:00:00") });
    const session = await formSession(app, "/");
    const response = await request(app).post("/statements/month").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      monthKey: "2026-06",
      income: "7444.00",
      vehicleBalance: "44000.00",
      vehicleBalanceAsOf: "2026-06-01",
      vehiclePayment: "462.18",
      note: "June opening statement",
    });

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/?month=2026-06&saved=statement");
    assert.equal(app.locals.store.monthlyStatement("2026-06").income_cents, 744400);
    assert.equal(app.locals.store.vehicle().balance_cents, 4400000);

    const dashboard = await request(app).get("/?month=2026-06");
    assert.match(dashboard.text, /June 2026/);
    assert.match(dashboard.text, /\$7,444\.00/);
    assert.doesNotMatch(dashboard.text, /id="statementModal" tabindex="-1" aria-labelledby="statementTitle" aria-hidden="true" data-auto-open-modal/);
  });

  it("uses captured income after a statement snapshot across Focus, Cashflow, and Debt", async () => {
    const { app } = newApp(null, false, { currentDate: new Date("2026-06-09T12:00:00") });
    const statementSession = await formSession(app, "/?month=2026-06");

    await request(app).post("/statements/month").set("Cookie", statementSession.cookie).type("form").send({
      _csrf: statementSession.token,
      confirmed: "yes",
      monthKey: "2026-06",
      previousBalance: "0.00",
      previousBalanceAsOf: "2026-06-01",
      income: "100.00",
      vehicleBalance: "44000.00",
      vehicleBalanceAsOf: "2026-06-01",
      vehiclePayment: "462.18",
      note: "Opening placeholder",
    }).expect(302);

    const cashSession = await formSession(app, "/cashflow?month=2026-06");
    await request(app).post("/cashflow/income").set("Cookie", cashSession.cookie).type("form").send({
      _csrf: cashSession.token,
      confirmed: "yes",
      label: "Paycheck",
      amount: "9000.00",
      entryDate: "2026-06-24",
      note: "Recent paycheck",
    }).expect(302);

    const dashboard = await request(app).get("/?month=2026-06");
    const cashflow = await request(app).get("/cashflow?month=2026-06");
    const debts = await request(app).get("/debts?month=2026-06");

    assert.match(dashboard.text, /Income<\/p><strong>\$9,000\.00<\/strong>/);
    assert.match(cashflow.text, /Monthly income entries<\/p><strong>\$9,000\.00<\/strong>/);
    assert.match(debts.text, /\$6,810\.00 spare after bills/);
    assert.doesNotMatch(dashboard.text, /Income<\/p><strong>\$100\.00<\/strong>/);
  });

  it("requires a matching CSRF cookie and form token on mutations", async () => {
    const { app } = newApp();
    const response = await request(app).post("/cashflow/income").type("form").send({
      label: "Bonus",
      amount: "50.00",
      entryDate: "2026-05-23",
    });

    assert.equal(response.status, 403);
    assert.match(response.text, /That request expired/);
    assert.match(response.text, /error-illustration\.svg/);
  });

  it("requires a confirmation check before accepted changes", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/cashflow");
    const response = await request(app).post("/cashflow/income").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      label: "Bonus",
      amount: "50.00",
      entryDate: "2026-05-23",
    });

    assert.equal(response.status, 400);
    assert.match(response.text, /Confirmation needed/);
  });

  it("renders designed fallback pages for missing routes and unexpected errors", async () => {
    const missing = newApp();
    const notFound = await request(missing.app).get("/nowhere");
    assert.equal(notFound.status, 404);
    assert.match(notFound.text, /We wandered off/);
    assert.match(notFound.text, /error-illustration\.svg/);

    const broken = newApp(null, false, {
      newsProvider: {
        forTab: async () => {
          throw new Error("fixture failure");
        },
        refreshAll: async () => {},
      },
    });
    const response = await request(broken.app).get("/");
    assert.equal(response.status, 500);
    assert.match(response.text, /We hit a bump/);
  });

  it("records a debt payment and keeps it in the SQLite database", async () => {
    const { app, dbPath } = newApp(null, false, { currentDate: new Date("2026-06-09T12:00:00") });
    const session = await formSession(app, "/debts?month=2026-06");
    const citizens = app.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");

    const save = await request(app)
      .post("/debts/payments")
      .set("Cookie", session.cookie)
      .type("form")
      .send({
        _csrf: session.token,
        confirmed: "yes",
        focusMonth: "2026-06",
        accountId: String(citizens.id),
        amount: "49.70",
        paymentDate: "2026-05-23",
        note: "First quick win",
      });

    assert.equal(save.status, 302);
    assert.equal(save.headers.location, "/debts?month=2026-06&saved=1");
    app.locals.newsTimer?.stop();
    app.locals.store.close();
    instances.pop();

    const restored = createApp({ dbPath, authentication: false });
    instances.push(restored);
    const updated = restored.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");
    assert.equal(updated.balance_cents, 26880);
    assert.equal(restored.locals.store.debtActivity(1)[0].note, "First quick win");
  });

  it("subtracts monthly bills and recorded debt payments from cashflow available cash", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/debts");
    const citizens = app.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");
    const vehicle = app.locals.store.vehicle();

    await request(app).post("/statements/month").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      monthKey: "2026-05",
      previousBalance: "500.00",
      previousBalanceAsOf: "2026-05-01",
      income: "7171.00",
      vehicleBalance: (vehicle.balance_cents / 100).toFixed(2),
      vehicleBalanceAsOf: vehicle.balance_as_of,
      vehiclePayment: (vehicle.monthly_payment_cents / 100).toFixed(2),
      note: "May opening cash",
    }).expect(302);

    await request(app)
      .post("/debts/payments")
      .set("Cookie", session.cookie)
      .type("form")
      .send({
        _csrf: session.token,
        confirmed: "yes",
        accountId: String(citizens.id),
        amount: "49.70",
        paymentDate: "2026-05-23",
        note: "Cashflow impact",
      })
      .expect(302);

    const cashflow = await request(app).get("/cashflow?month=2026-05");
    assert.match(cashflow.text, /Debt paid so far/);
    assert.match(cashflow.text, /\$49\.70/);
    assert.match(cashflow.text, /Previous Balance/);
    assert.match(cashflow.text, /\$500\.00/);
    assert.match(cashflow.text, /Available margin/);
    assert.match(cashflow.text, /\$2,110\.30/);
    assert.doesNotMatch(cashflow.text, /\$NaN/);
  });

  it("shows only the focused month in cashflow spending history", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/cashflow?month=2026-06");

    await request(app).post("/cashflow/spending").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      label: "June coffee",
      amount: "12.34",
      entryDate: "2026-06-04",
      note: "Focused month only",
    }).expect(302);

    const june = await request(app).get("/cashflow?month=2026-06");
    assert.match(june.text, /Spending history/);
    assert.match(june.text, /June coffee/);
    assert.doesNotMatch(june.text, /Rent/);
    assert.match(june.text, /class="cashflow-table spending-table"/);
    assert.match(june.text, /data-label="Date"/);
    assert.match(june.text, /data-label="Amount"/);
    assert.match(june.text, /data-bs-target="#addIncomeModal"/);
    assert.match(june.text, /id="addIncomeModal"/);

    const may = await request(app).get("/cashflow?month=2026-05");
    assert.match(may.text, /Rent/);
    assert.doesNotMatch(may.text, /June coffee/);
  });

  it("reverses a recorded debt payment when its ledger entry is deleted", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/debts");
    const account = app.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");
    await request(app).post("/debts/payments").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      accountId: String(account.id),
      amount: "49.70",
      paymentDate: "2026-05-23",
      note: "Correction test",
    }).expect(302);
    const activity = app.locals.store.debtActivity(1)[0];

    await request(app).post(`/debts/payments/${activity.id}/delete`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
    }).expect(302);
    assert.equal(app.locals.store.debts().find((debt) => debt.id === account.id).balance_cents, account.balance_cents);
  });

  it("validates balance updates rather than persisting malformed amounts", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/debts");
    const debts = app.locals.store.debts();
    const form = { _csrf: session.token, confirmed: "yes", focusMonth: "2026-05", snapshotDate: "2026-05-23" };
    debts.forEach((debt) => {
      form[`debt_${debt.id}`] = debt.name === "Chase Freedom Unlimited" ? "-4.00" : "10.00";
    });

    const response = await request(app).post("/debts/balances").set("Cookie", session.cookie).type("form").send(form);
    assert.equal(response.headers.location, "/debts?month=2026-05&error=1");
    assert.equal(app.locals.store.debts().find((debt) => debt.name === "Chase Freedom Unlimited").balance_cents, 428000);
  });

  it("updates a single debt balance from Payoff Priority", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/debts?month=2026-05");
    const account = app.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");

    const response = await request(app).post(`/debts/accounts/${account.id}/balance`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      focusMonth: "2026-05",
      balance: "315.42",
      snapshotDate: "2026-05-24",
    });

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/debts?month=2026-05&saved=1");
    assert.equal(app.locals.store.debts().find((debt) => debt.id === account.id).balance_cents, 31542);
    const activity = app.locals.store.debtActivity(1)[0];
    assert.equal(activity.activity_type, "balance_update");
    assert.equal(activity.amount_cents, 31542);
  });

  it("adds a debt account from the page and stores its note", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/debts?month=2026-06");
    const initialPage = await request(app).get("/debts?month=2026-06");
    assert.match(initialPage.text, /data-bs-target="#addDebtModal">[\s\S]*Add new/);
    assert.equal([...initialPage.text.matchAll(/class="debt-note"/g)].length, app.locals.store.debts().length);

    const note = "Intro APR through December\nCall issuer after payment posts.";
    const response = await request(app).post("/debts/accounts").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      focusMonth: "2026-06",
      name: "New Visa",
      balance: "125.50",
      creditLimit: "2000.00",
      apr: "19.99",
      minimumPayment: "25.00",
      paymentDueDay: "12",
      statementCloseDay: "18",
      autopay: "0",
      note,
    });

    assert.equal(response.headers.location, "/debts?month=2026-06&saved=1");
    const account = app.locals.store.debts().find((debt) => debt.name === "New Visa");
    assert.equal(account.note, note);
    const page = await request(app).get("/debts?month=2026-06");
    assert.match(page.text, /Note for New Visa/);
    assert.match(page.text, /Intro APR through December\nCall issuer after payment posts\./);
  });

  it("updates credit timing details for smarter debt alerts", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/debts?month=2026-05");
    const account = app.locals.store.debts().find((debt) => debt.name === "Discover it Cash Back");

    const profile = {
      _csrf: session.token,
      confirmed: "yes",
      focusMonth: "2026-05",
      name: "Discover it Cash Back",
      creditLimit: "750.00",
      apr: "22.49",
      minimumPayment: "35.00",
      paymentDueDay: "11",
      statementCloseDay: "15",
      autopay: "1",
      note: "Call issuer & verify promotional rate.",
    };
    const response = await request(app).post(`/debts/accounts/${account.id}/profile`).set("Cookie", session.cookie).type("form").send(profile);

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/debts?month=2026-05&saved=1");
    const updated = app.locals.store.debts().find((debt) => debt.id === account.id);
    assert.equal(updated.credit_limit_cents, 75000);
    assert.equal(updated.minimum_payment_cents, 3500);
    assert.equal(updated.payment_due_day, 11);
    assert.equal(updated.statement_close_day, 15);
    assert.equal(updated.autopay, 1);
    assert.equal(updated.note, profile.note);

    const page = await request(app).get("/debts?month=2026-05");
    assert.match(page.text, /Call issuer &amp; verify promotional rate\./);
    const oversizedNoteResponse = await request(app).post(`/debts/accounts/${account.id}/profile`).set("Cookie", session.cookie).type("form").send({
      ...profile,
      note: "x".repeat(1001),
    });
    assert.equal(oversizedNoteResponse.headers.location, "/debts?month=2026-05&error=1");
    assert.equal(app.locals.store.debts().find((debt) => debt.id === account.id).note, profile.note);
  });

  it("stores income and vehicle updates while escaping user-provided labels", async () => {
    const { app } = newApp();
    const cashSession = await formSession(app, "/cashflow");
    const incomeSave = await request(app).post("/cashflow/income").set("Cookie", cashSession.cookie).type("form").send({
      _csrf: cashSession.token,
      confirmed: "yes",
      label: "<script>alert(1)</script>",
      amount: "125.50",
      entryDate: "2026-05-23",
      note: "Salary adjustment",
    }).expect(302);

    assert.equal(incomeSave.headers.location, "/cashflow?month=2026-05&saved=1");
    const cashflow = await request(app).get("/cashflow?month=2026-05");
    assert.doesNotMatch(cashflow.text, /<script>alert\(1\)<\/script>/);
    assert.match(cashflow.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

    const carSession = await formSession(app, "/vehicle");
    await request(app).post("/vehicle/payments").set("Cookie", carSession.cookie).type("form").send({
      _csrf: carSession.token,
      confirmed: "yes",
      amount: "462.18",
      paymentDate: "2026-05-23",
      principal: "700.00",
      status: "completed",
      note: "May payment",
    }).expect(302);

    assert.equal(app.locals.store.vehicle().balance_cents, 1615000);
  });

  it("updates and deletes a vehicle payment while correctly reversing principal", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/vehicle");
    await request(app).post("/vehicle/payments").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      amount: "462.18",
      paymentDate: "2026-05-23",
      principal: "700.00",
      status: "completed",
      note: "Principal trial",
    }).expect(302);
    const payment = app.locals.store.vehiclePayments().find((entry) => entry.note === "Principal trial");
    await request(app).post(`/vehicle/payments/${payment.id}/update`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      amount: "462.18",
      paymentDate: "2026-05-23",
      principal: "600.00",
      status: "completed",
      note: "Principal adjusted",
    }).expect(302);
    assert.equal(app.locals.store.vehicle().balance_cents, 1625000);

    await request(app).post(`/vehicle/payments/${payment.id}/delete`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
    }).expect(302);
    assert.equal(app.locals.store.vehicle().balance_cents, 1685000);
  });

  it("creates, edits, and deletes recurring monthly bills from command center", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/");

    await request(app).post("/bills").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      focusMonth: "2026-05",
      name: "Gym membership",
      category: "Home",
      amount: "85.90",
      dueDay: "14",
      frequency: "monthly",
      autopay: "1",
      note: "Fiber",
    }).expect(302);

    let bill = app.locals.store.bills().find((item) => item.name === "Gym membership");
    assert.equal(bill.amount_cents, 8590);
    const dashboard = await request(app).get("/");
    assert.match(dashboard.text, new RegExp(`class="allocation-link" href="#editBill${bill.id}" data-bs-toggle="modal" data-bs-target="#editBill${bill.id}"`));
    assert.match(dashboard.text, /aria-label="Edit Gym membership bill allocation"/);
    assert.match(dashboard.text, /class="allocation-list allocation-list-left"/);
    assert.match(dashboard.text, /class="allocation-list allocation-list-right"/);

    await request(app).post(`/bills/${bill.id}/update`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      focusMonth: "2026-06",
      name: "Gym membership",
      category: "Home",
      amount: "95.90",
      dueDay: "14",
      frequency: "monthly",
      autopay: "1",
      note: "Faster plan",
    }).expect(302);
    bill = app.locals.store.bills().find((item) => item.name === "Gym membership");
    assert.equal(bill.amount_cents, 9590);
    const updatedDashboard = await request(app).get("/?month=2026-06");
    assert.match(updatedDashboard.text, new RegExp(`href="#billTrend${bill.id}"[\\s\\S]*Trend`));
    assert.match(updatedDashboard.text, /class="bill-trend-chart"/);
    assert.match(updatedDashboard.text, /May 2026/);
    assert.match(updatedDashboard.text, /June 2026/);
    assert.match(updatedDashboard.text, /\$85\.90/);
    assert.match(updatedDashboard.text, /\$95\.90/);
    const mayDashboard = await request(app).get("/?month=2026-05");
    assert.match(mayDashboard.text, /aria-label="Edit Gym membership bill allocation"(?:(?!<\/a>)[\s\S])*<strong>\$85\.90<\/strong>/);
    assert.doesNotMatch(mayDashboard.text, /aria-label="Edit Gym membership bill allocation"(?:(?!<\/a>)[\s\S])*<strong>\$95\.90<\/strong>/);
    assert.match(updatedDashboard.text, /aria-label="Edit Gym membership bill allocation"(?:(?!<\/a>)[\s\S])*<strong>\$95\.90<\/strong>/);

    await request(app).post(`/bills/${bill.id}/delete`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
    }).expect(302);
    assert.equal(app.locals.store.bills().some((item) => item.name === "Gym membership"), false);
  });

  it("supports editable and removable cashflow records", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/cashflow");
    const income = app.locals.store.income()[0];
    const incomeCount = app.locals.store.income().length;

    await request(app).post(`/cashflow/income/${income.id}/update`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
      label: "Updated salary",
      amount: "7200.00",
      entryDate: "2026-05-01",
      note: "Promotion",
    }).expect(302);
    assert.equal(app.locals.store.income().find((entry) => entry.id === income.id).source, "Updated salary");

    await request(app).post(`/cashflow/income/${income.id}/delete`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token,
      confirmed: "yes",
    }).expect(302);
    assert.equal(app.locals.store.income().length, incomeCount - 1);
    assert.ok(!app.locals.store.income().some((entry) => entry.id === income.id));
  });
});

describe("spreadsheet spending import", () => {
  const file = [
    "Date,Description,Amount",
    "11/03/2031,Kroger groceries,84.12",
    "11/04/2031,Pottery class,40.00",
    "someday,Mystery charge,3.00",
    "",
  ].join("\r\n");

  function upload(app, session, content, name = "spending.csv") {
    return request(app).post("/cashflow/import").set("Cookie", session.cookie)
      .field("_csrf", session.token)
      .field("focusMonth", "2031-11")
      .attach("file", Buffer.from(content), name);
  }

  it("offers the import on Cashflow with instructions and a sample file", async () => {
    const { app } = newApp();
    const page = await request(app).get("/cashflow?month=2031-11").expect(200);
    assert.match(page.text, /data-bs-target="#importSpendingModal"/);
    assert.match(page.text, /id="importSpendingModal"/);
    assert.match(page.text, /enctype="multipart\/form-data"/);
    assert.match(page.text, /Your sheet only needs these three columns/);
    const sample = await request(app).get("/cashflow/import/sample.csv?month=2031-11").expect(200);
    assert.match(sample.headers["content-type"], /text\/csv/);
    assert.match(sample.headers["content-disposition"], /attachment/);
    assert.match(sample.text, /^Date,Description,Amount\r\n11\/01\/2031,Kroger groceries,84\.12/);
  });

  it("uploads, reviews, imports with a fallback category, skips repeats, and undoes", async () => {
    const { app } = newApp();
    const store = app.locals.store;
    const session = await formSession(app, "/cashflow?month=2031-11");

    const uploaded = await upload(app, session, file).expect(302);
    const reviewPath = uploaded.headers.location;
    assert.match(reviewPath, /^\/cashflow\/import\/\d+\?month=2031-11$/);
    assert.equal(store.spendingForMonth("2031-11").length, 0, "nothing is saved before review");

    const review = await request(app).get(reviewPath).set("Cookie", session.cookie).expect(200);
    assert.match(review.text, /Review your import/);
    assert.match(review.text, /Kroger groceries/);
    assert.match(review.text, /Pottery class/);
    assert.match(review.text, /Row 4/);
    assert.match(review.text, /isn&#39;t a date FinPath recognizes|isn't a date FinPath recognizes/);
    assert.match(review.text, /Import 2 expenses/);
    assert.match(review.text, /name="cat\.f\.0" value="Groceries"/);
    assert.match(review.text, /name="cat\.f\.1" value="Uncategorized"/);

    const id = reviewPath.match(/import\/(\d+)/)[1];
    const confirmed = await request(app).post(`/cashflow/import/${id}/confirm`).set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, confirmed: "yes", focusMonth: "2031-11", "cat.f.0": "Groceries", "cat.f.1": "Hobbies" }).expect(302);
    assert.equal(confirmed.headers.location, `/cashflow?month=2031-11&imported=${id}`);
    const saved = store.spendingForMonth("2031-11");
    assert.deepEqual(saved.map((entry) => [entry.entry_date, entry.category, entry.note, entry.amount_cents]).sort(), [
      ["2031-11-03", "Groceries", "Kroger groceries", 8412],
      ["2031-11-04", "Hobbies", "Pottery class", 4000],
    ]);

    const landing = await request(app).get(confirmed.headers.location).set("Cookie", session.cookie).expect(200);
    assert.match(landing.text, /Imported <strong>2 expenses<\/strong>/);
    assert.match(landing.text, /Undo import/);
    assert.match(landing.text, /Recent imports/);

    // The same file again: both rows are already saved, so nothing is ready.
    const again = await upload(app, session, file).expect(302);
    const second = await request(app).get(again.headers.location).set("Cookie", session.cookie).expect(200);
    assert.match(second.text, /Already in FinPath \(2\)/);
    assert.doesNotMatch(second.text, /Also import the/);
    assert.match(second.text, /Nothing new to import/);
    const secondId = again.headers.location.match(/import\/(\d+)/)[1];
    await request(app).post(`/cashflow/import/${secondId}/cancel`).set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, focusMonth: "2031-11" }).expect(302)
      .expect("Location", "/cashflow?month=2031-11&importCancelled=1");
    await request(app).get(again.headers.location).set("Cookie", session.cookie).expect(302)
      .expect("Location", /importError=expired/);

    const undone = await request(app).post(`/cashflow/import/${id}/undo`).set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, confirmed: "yes", focusMonth: "2031-11" }).expect(302);
    assert.equal(undone.headers.location, "/cashflow?month=2031-11&undone=2");
    assert.equal(store.spendingForMonth("2031-11").length, 0);
    const afterUndo = await request(app).get(undone.headers.location).set("Cookie", session.cookie).expect(200);
    assert.match(afterUndo.text, /Import undone. Removed 2 expenses./);
    await request(app).post(`/cashflow/import/${id}/undo`).set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, confirmed: "yes", focusMonth: "2031-11" }).expect(302)
      .expect("Location", /importError=gone/);
  });

  it("fills in dates without a year from the month picked in the import window", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/cashflow?month=2031-11");
    const uploaded = await request(app).post("/cashflow/import").set("Cookie", session.cookie)
      .field("_csrf", session.token).field("focusMonth", "2031-11").field("assumeMonth", "2031-02")
      .attach("file", Buffer.from("Item/Category,Amount,Due Date\nHouse,1197.49,1st\nBarclays,100,31st\n"), "budget.csv").expect(302);
    const review = await request(app).get(uploaded.headers.location).set("Cookie", session.cookie).expect(200);
    assert.match(review.text, /2 dates were missing a year or month/);
    assert.match(review.text, /February 2031/);
    assert.match(review.text, /1 day past the end of the month/);
    assert.match(review.text, /Feb 28, 2031/);
    const page = await request(app).get("/cashflow?month=2031-11").expect(200);
    assert.match(page.text, /name="assumeMonth" type="month" value="2031-11"/);
  });

  it("files rows under existing categories in their saved spelling, or creates new ones", async () => {
    const { app } = newApp();
    const store = app.locals.store;
    store.addSpending({ label: "Eating Out", amountCents: 1000, date: "2031-10-01", note: "" });
    const session = await formSession(app, "/cashflow?month=2031-11");
    const uploaded = await upload(app, session, "Date,Description,Amount\n11/03/2031,Taco truck,12.00\n11/04/2031,Pho place,15.00\n11/05/2031,Kayak rental,40.00\n11/06/2031,Paddle,25.00\n").expect(302);
    const id = uploaded.headers.location.match(/import\/(\d+)/)[1];
    const review = await request(app).get(uploaded.headers.location).set("Cookie", session.cookie).expect(200);
    assert.match(review.text, /<option value="Eating Out">/);
    await request(app).post(`/cashflow/import/${id}/confirm`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token, confirmed: "yes", focusMonth: "2031-11",
      "cat.f.0": "eating out", "cat.f.1": "EATING OUT", "cat.f.2": "Water sports", "cat.f.3": "water Sports",
    }).expect(302);
    assert.deepEqual(store.spendingForMonth("2031-11").map((entry) => [entry.note, entry.category]).sort(), [
      ["Kayak rental", "Water sports"],
      ["Paddle", "Water sports"],
      ["Pho place", "Eating Out"],
      ["Taco truck", "Eating Out"],
    ]);
  });

  it("saves edited dates, descriptions and amounts, and sends invalid edits back for review", async () => {
    const { app } = newApp();
    const store = app.locals.store;
    const session = await formSession(app, "/cashflow?month=2031-11");
    const uploaded = await upload(app, session, "Date,Description,Amount\n11/03/2031,KROGER #123,84.12\n11/04/2031,AMZN Mktp,40.00\n").expect(302);
    const id = uploaded.headers.location.match(/import\/(\d+)/)[1];
    const review = await request(app).get(uploaded.headers.location).set("Cookie", session.cookie).expect(200);
    assert.match(review.text, /name="date\.f\.0" value="2031-11-03"/);
    assert.match(review.text, /name="desc\.f\.0" value="KROGER #123"/);
    assert.match(review.text, /name="amt\.f\.0" value="84\.12"/);

    const send = (fields) => request(app).post(`/cashflow/import/${id}/confirm`).set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, confirmed: "yes", focusMonth: "2031-11", ...fields });
    // Row 3 gets an empty description and a zero amount: nothing is saved, row 2's edits are kept.
    const rejected = await send({ "desc.f.0": "Kroger weekly shop", "amt.f.0": "80.50", "desc.f.1": " ", "amt.f.1": "0" }).expect(302);
    assert.equal(rejected.headers.location, `/cashflow/import/${id}?month=2031-11&invalid=3`);
    assert.equal(store.spendingForMonth("2031-11").length, 0);
    const again = await request(app).get(rejected.headers.location).set("Cookie", session.cookie).expect(200);
    assert.match(again.text, /Row 3 needs a date, a description, and an amount above \$0/);
    assert.match(again.text, /import-row is-invalid/);
    assert.match(again.text, /name="desc\.f\.0" value="Kroger weekly shop"/);
    assert.match(again.text, /name="desc\.f\.1" value=""/, "the field to fix is left as typed");
    assert.match(again.text, /name="amt\.f\.1" value="0\.00"/);
    assert.match(again.text, /name="amt\.f\.0" value="80\.50"/);

    await send({ "date.f.0": "2031-11-05", "desc.f.0": "Kroger weekly shop", "amt.f.0": "80.50", "desc.f.1": "Amazon: printer ink", "amt.f.1": "39.99", "cat.f.1": "Office" })
      .expect(302).expect("Location", `/cashflow?month=2031-11&imported=${id}`);
    assert.deepEqual(store.spendingForMonth("2031-11").map((entry) => [entry.entry_date, entry.note, entry.category, entry.amount_cents]).sort(), [
      ["2031-11-04", "Amazon: printer ink", "Office", 3999],
      ["2031-11-05", "Kroger weekly shop", "Groceries", 8050],
    ]);

    // After import, entries are edited like any other expense, and the window says where they came from.
    const page = await request(app).get("/cashflow?month=2031-11").set("Cookie", session.cookie).expect(200);
    assert.match(page.text, /<span>Description<\/span>/);
    assert.match(page.text, /Added by a spreadsheet import/);
    const entry = store.spendingForMonth("2031-11").find((item) => item.note === "Kroger weekly shop");
    await request(app).post(`/cashflow/spending/${entry.id}/update`).set("Cookie", session.cookie).type("form").send({
      _csrf: session.token, confirmed: "yes", focusMonth: "2031-11", label: "Groceries", amount: "81.00", entryDate: "2031-11-06", note: "Kroger, corrected",
    }).expect(302);
    const updated = store.spendingForMonth("2031-11").find((item) => item.id === entry.id);
    assert.deepEqual([updated.entry_date, updated.note, updated.amount_cents, updated.import_id], ["2031-11-06", "Kroger, corrected", 8100, Number(id)]);
  });

  it("imports possible duplicates only when asked", async () => {
    const { app } = newApp();
    const store = app.locals.store;
    store.addSpending({ label: "Groceries", amountCents: 8412, date: "2031-11-03", note: "" });
    const session = await formSession(app, "/cashflow?month=2031-11");
    const uploaded = await upload(app, session, "Date,Description,Amount\n11/03/2031,KROGER #44,84.12\n").expect(302);
    const id = uploaded.headers.location.match(/import\/(\d+)/)[1];
    const review = await request(app).get(uploaded.headers.location).set("Cookie", session.cookie).expect(200);
    assert.match(review.text, /Also import the 1 possible duplicate/);
    await request(app).post(`/cashflow/import/${id}/confirm`).set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, confirmed: "yes", focusMonth: "2031-11", includePossible: "yes", "cat.p.0": "Food shop" }).expect(302);
    assert.equal(store.spendingForMonth("2031-11").length, 2);
    assert.ok(store.spendingForMonth("2031-11").some((entry) => entry.note === "KROGER #44" && entry.category === "Food shop"));
  });

  it("rejects uploads without a token or with files it can't read", async () => {
    const { app } = newApp();
    const session = await formSession(app, "/cashflow?month=2031-11");
    await request(app).post("/cashflow/import").set("Cookie", session.cookie)
      .attach("file", Buffer.from(file), "spending.csv").expect(403);
    await upload(app, session, "binary", "old.xls").expect(302).expect("Location", "/cashflow?month=2031-11&importError=type");
    await upload(app, session, "Name,Color\nA,blue\n").expect(302).expect("Location", /importError=columns/);
    await upload(app, session, "x".repeat(2 * 1024 * 1024 + 10)).expect(302).expect("Location", /importError=size/);
    await request(app).post("/cashflow/import").set("Cookie", session.cookie).field("_csrf", session.token)
      .field("focusMonth", "2031-11").expect(302).expect("Location", /importError=missing/);
    const page = await request(app).get("/cashflow?month=2031-11&importError=columns").expect(200);
    assert.match(page.text, /couldn&#39;t find Date, Description and Amount columns|couldn't find Date, Description and Amount columns/);
    await request(app).post("/cashflow/import/999/confirm").set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, confirmed: "yes", focusMonth: "2031-11" }).expect(302).expect("Location", /importError=expired/);
  });
});

describe("cashflow pay-cycle tracking", () => {
  function savePeriod(app, session, fields) {
    return request(app).post("/cashflow/settings/period").set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, focusMonth: "2031-12", ...fields });
  }

  it("shows a pay cycle named after the month it ends in, and lets one cycle's dates move", async () => {
    const { app } = newApp();
    const store = app.locals.store;
    store.addSpending({ label: "Groceries", amountCents: 1111, date: "2031-11-22", note: "Last day of the November cycle" });
    store.addSpending({ label: "Groceries", amountCents: 2222, date: "2031-11-23", note: "First day of the December cycle" });
    store.addSpending({ label: "Gas", amountCents: 3333, date: "2031-12-22", note: "Last day of the December cycle" });
    const session = await formSession(app, "/cashflow?month=2031-12");

    const calendar = await request(app).get("/cashflow?month=2031-12").expect(200);
    assert.doesNotMatch(calendar.text, /Pay cycle:/);
    assert.match(calendar.text, /id="periodModal"/);

    await savePeriod(app, session, { mode: "cycle", cycleDay: "23" }).expect(302).expect("Location", "/cashflow?month=2031-12&periodSaved=1");
    const december = await request(app).get("/cashflow?month=2031-12").expect(200);
    assert.match(december.text, /Pay cycle: Nov 23 – Dec 22, 2031/);
    assert.match(december.text, /First day of the December cycle/);
    assert.match(december.text, /Last day of the December cycle/);
    assert.doesNotMatch(december.text, /Last day of the November cycle/);
    assert.match(december.text, /name="cycleStart" type="date" value="2031-11-23"/);

    // Payroll came two days early: move December's cycle; November now ends on the 20th.
    await savePeriod(app, session, { mode: "cycle", cycleDay: "23", cycleStart: "2031-11-21", cycleEnd: "2031-12-20" })
      .expect(302).expect("Location", "/cashflow?month=2031-12&periodSaved=1");
    const moved = await request(app).get("/cashflow?month=2031-12").expect(200);
    assert.match(moved.text, /Pay cycle: Nov 21 – Dec 20, 2031/);
    assert.match(moved.text, /Last day of the November cycle/, "Nov 22 now belongs to December");
    assert.doesNotMatch(moved.text, /Last day of the December cycle/, "Dec 22 moved to January");
    const november = await request(app).get("/cashflow?month=2031-11").expect(200);
    assert.match(november.text, /Pay cycle: Oct 23 – Nov 20, 2031/);
    const january = await request(app).get("/cashflow?month=2032-01").expect(200);
    assert.match(january.text, /Pay cycle: Dec 21 – Jan 22, 2032/);
    assert.match(january.text, /Last day of the December cycle/);

    // Saving an expense lands on the cycle that holds its date.
    await request(app).post("/cashflow/spending").set("Cookie", session.cookie).type("form").send({
      _csrf: session.token, confirmed: "yes", focusMonth: "2031-12", label: "Dining", amount: "20.00", entryDate: "2031-12-21", note: "",
    }).expect(302).expect("Location", "/cashflow?month=2032-01&saved=1");

    // Impossible ranges are refused.
    await savePeriod(app, session, { mode: "cycle", cycleDay: "23", cycleStart: "2031-12-10", cycleEnd: "2031-12-12" })
      .expect(302).expect("Location", "/cashflow?month=2031-12&error=period");

    // Back to calendar months.
    await savePeriod(app, session, { mode: "calendar" }).expect(302);
    const back = await request(app).get("/cashflow?month=2031-12").expect(200);
    assert.doesNotMatch(back.text, /Pay cycle:/);
    assert.match(back.text, /Last day of the December cycle/);
    assert.doesNotMatch(back.text, /First day of the December cycle/);
  });
});

describe("clearing a month of spending", () => {
  function clearMonth(app, session, fields) {
    return request(app).post("/cashflow/spending/clear").set("Cookie", session.cookie).type("form")
      .send({ _csrf: session.token, ...fields });
  }

  it("removes only that month's expenses, after confirmation, and keeps income", async () => {
    const { app } = newApp();
    const store = app.locals.store;
    store.addSpending({ label: "Groceries", amountCents: 4000, date: "2031-03-01", note: "Wrong month A" });
    store.addSpending({ label: "Dining", amountCents: 2500, date: "2031-03-31", note: "Wrong month B" });
    store.addSpending({ label: "Gas", amountCents: 3000, date: "2031-04-01", note: "April stays" });
    store.addIncome({ label: "Salary", amountCents: 500000, date: "2031-03-15", note: "March pay stays" });
    const session = await formSession(app, "/cashflow?month=2031-03");

    const page = await request(app).get("/cashflow?month=2031-03").expect(200);
    assert.match(page.text, /data-confirm-message="Delete all 2 expenses for March 2031, totaling \$65\.00\?/);
    assert.match(page.text, /data-clear-month/);

    await clearMonth(app, session, { focusMonth: "2031-03" }).expect(400);
    assert.equal(store.spending().filter((entry) => entry.entry_date.startsWith("2031-03")).length, 2, "nothing cleared without confirmation");

    // A missing or bad month never falls back to clearing the current one.
    await clearMonth(app, session, { confirmed: "yes" }).expect(302).expect("Location", /error=1/);
    await clearMonth(app, session, { confirmed: "yes", focusMonth: "nope" }).expect(302).expect("Location", /error=1/);
    assert.equal(store.spending().filter((entry) => entry.entry_date.startsWith("2031-03")).length, 2);

    await clearMonth(app, session, { confirmed: "yes", focusMonth: "2031-03" })
      .expect(302).expect("Location", "/cashflow?month=2031-03&cleared=2");
    const after = await request(app).get("/cashflow?month=2031-03&cleared=2").expect(200);
    assert.match(after.text, /Cleared 2 expenses\./);
    assert.doesNotMatch(after.text, /Wrong month [AB]/);
    assert.doesNotMatch(after.text, /data-clear-month/, "nothing left to clear");
    assert.match(after.text, /March pay stays/);
    assert.ok(store.spending().some((entry) => entry.note === "April stays"));
  });

  it("follows the pay cycle and drops emptied imports from Recent imports", async () => {
    const { app } = newApp();
    const store = app.locals.store;
    store.saveSetting("cashflow.period", "cycle");
    store.saveSetting("cashflow.cycle_day", "23");
    store.addSpending({ label: "Groceries", amountCents: 1000, date: "2031-05-22", note: "May cycle" });
    const importId = store.createSpendingImport("june.csv", {});
    store.commitSpendingImport(importId, [
      { date: "2031-05-23", description: "June cycle import", category: "Food", amountCents: 2000 },
      { date: "2031-06-22", description: "June cycle import end", category: "Food", amountCents: 3000 },
    ]);
    assert.equal(store.recentSpendingImports().length, 1);
    const session = await formSession(app, "/cashflow?month=2031-06");

    const page = await request(app).get("/cashflow?month=2031-06").expect(200);
    assert.match(page.text, /Delete all 2 expenses for June 2031 \(May 23 – Jun 22\), totaling \$50\.00\?/);

    await clearMonth(app, session, { confirmed: "yes", focusMonth: "2031-06" })
      .expect(302).expect("Location", "/cashflow?month=2031-06&cleared=2");
    assert.deepEqual(store.spending().filter((entry) => entry.entry_date.startsWith("2031-")).map((entry) => entry.note), ["May cycle"]);
    assert.equal(store.recentSpendingImports().length, 0, "an import with nothing left is not offered for undo");
  });
});

describe("security hardening", () => {
  const localAuth = {
    appBaseUrl: "http://localhost:8000",
    sessionSecret: "a-long-test-session-secret-that-never-leaves-the-server",
    localPass: true,
  };

  it("only redirects to paths on this app after sign-in", async () => {
    const { app } = newApp(null, localAuth);
    const cases = [
      ["/\\evil.example", "/"],
      ["/\\/evil.example", "/"],
      ["//evil.example", "/"],
      ["/\t/evil.example", "/"],
      ["https://evil.example", "/"],
      ["/login?next=%2F", "/"],
      ["/auth/local", "/"],
      ["/cashflow?month=2026-05", "/cashflow?month=2026-05"],
      ["/%5Cevil.example", "/%5Cevil.example"],
    ];
    for (const [next, expected] of cases) {
      const response = await request(app).get(`/auth/local?next=${encodeURIComponent(next)}`).expect(302);
      assert.equal(response.headers.location, expected, `next=${JSON.stringify(next)}`);
    }
  });

  it("slows down a flood of requests but never counts static files", async () => {
    const { app } = newApp(null, false, { requestsPerMinute: 3 });
    for (let index = 0; index < 5; index += 1) await request(app).get("/styles.css").expect(200);
    for (let index = 0; index < 3; index += 1) await request(app).get("/health").expect(200);
    const limited = await request(app).get("/").expect(429);
    assert.match(limited.text, /Slow down a moment/);
    assert.ok(limited.headers["retry-after"], "tells the browser when to retry");
  });
});
