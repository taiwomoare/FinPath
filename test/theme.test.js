import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const css = readFileSync(join(root, "public", "styles.css"), "utf8");
const appScript = readFileSync(join(root, "public", "app.js"), "utf8");
const header = readFileSync(join(root, "views", "partials", "header.eta"), "utf8");
const index = readFileSync(join(root, "views", "index.eta"), "utf8");
const login = readFileSync(join(root, "views", "login.eta"), "utf8");
const favicon = readFileSync(join(root, "public", "assets", "favicon.svg"), "utf8");
const brandIcon = readFileSync(join(root, "public", "assets", "icons", "brand.svg"), "utf8");

function block(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(match, `${selector} block exists`);
  return match[1];
}

function varsFor(selector) {
  const values = {};
  for (const [, name, value] of block(selector).matchAll(/--([a-z0-9-]+):\s*([^;]+);/gi)) {
    values[name] = value.trim();
  }
  return values;
}

function valueOf(values, name) {
  const value = values[name];
  const reference = value?.match(/^var\(--([a-z0-9-]+)\)$/i);
  return reference ? valueOf(values, reference[1]) : value;
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return [0, 2, 4].map((start) => parseInt(value.slice(start, start + 2), 16));
}

function luminance(hex) {
  const channel = hexToRgb(hex).map((value) => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return (0.2126 * channel[0]) + (0.7152 * channel[1]) + (0.0722 * channel[2]);
}

function contrast(left, right) {
  const lighter = Math.max(luminance(left), luminance(right));
  const darker = Math.min(luminance(left), luminance(right));
  return (lighter + 0.05) / (darker + 0.05);
}

function hue(hex) {
  const [red, green, blue] = hexToRgb(hex).map((value) => value / 255);
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  if (delta === 0) return 0;
  const raw = max === red
    ? ((green - blue) / delta) % 6
    : max === green
      ? ((blue - red) / delta) + 2
      : ((red - green) / delta) + 4;
  return Math.round(60 * (raw < 0 ? raw + 6 : raw));
}

describe("theme visual system", () => {
  it("uses forest-green, blue, and crimson solid buttons with readable white text in both themes", () => {
    const light = varsFor(":root");
    const dark = { ...light, ...varsFor('html[data-theme="dark"]') };
    for (const theme of [light, dark]) {
      const primary = valueOf(theme, "primary-button-bg");
      const info = valueOf(theme, "info-button-bg");
      const success = valueOf(theme, "success-button-bg");
      const danger = valueOf(theme, "danger-button-bg");
      const text = valueOf(theme, "button-text");

      assert.ok(hue(primary) >= 140 && hue(primary) <= 165, "primary actions are the brand forest green");
      assert.ok(hue(info) >= 210 && hue(info) <= 230, "secondary update actions are blue");
      assert.ok(hue(success) >= 120 && hue(success) <= 165, "money-in and payment actions are green");
      assert.ok(hue(danger) >= 340 || hue(danger) <= 8, "destructive actions are crimson");
      for (const background of [primary, info, success, danger]) {
        assert.ok(contrast(background, text) >= 4.5, `${background} button text is readable`);
      }
    }
    assert.match(css, /\.button\.secondary,\n\.button\.success \{ background: var\(--success-button-bg\); \}/);
    assert.match(css, /\.button\.danger-fill \{ background: var\(--danger-button-bg\); \}/);
    assert.match(appScript, /confirmButton\.classList\.toggle\("danger-fill"/, "confirm turns crimson only for destructive actions");
  });

  it("keeps the canvas and cards visually separated while preserving readable contrast", () => {
    const oldSurfaceSeparation = contrast("#070b12", "#0d1420");
    const light = varsFor(":root");
    const dark = { ...light, ...varsFor('html[data-theme="dark"]') };

    assert.ok(contrast(dark.bg, dark.surface) > oldSurfaceSeparation, "dark cards lift clearly from the canvas");
    assert.ok(contrast(light.bg, light.surface) > 1.1, "light cards lift from the sage canvas");
    for (const theme of [light, dark]) {
      assert.ok(contrast(theme.ink, theme["ink-text"]) >= 7, "the featured ink tile text is readable");
      assert.ok(contrast(theme.surface, theme.green) >= 4.5, "green text links are readable");
      assert.ok(contrast(theme.surface, theme.crimson) >= 4.5, "crimson text is readable");
      assert.ok(contrast(theme.surface, theme.eyebrow) >= 4.5, "eyebrows are readable");
    }
    assert.ok(contrast(dark.bg, dark.text) >= 12, "dark text contrast is strong");
    assert.ok(contrast(light.bg, light.text) >= 12, "light text contrast is strong");
    assert.ok(contrast(dark.surface, dark.muted) >= 4.5, "dark secondary text is readable");
    assert.ok(contrast(light.surface, light.muted) >= 4.5, "light secondary text is readable");
    assert.ok(contrast(valueOf(dark, "primary-button-bg"), valueOf(dark, "button-text")) >= 4.5, "dark primary button is readable");
    assert.ok(contrast(valueOf(light, "primary-button-bg"), valueOf(light, "button-text")) >= 4.5, "light primary button is readable");
  });

  it("lays the app out with a fixed sidebar on desktop and a top bar on smaller screens", () => {
    assert.match(block(".site-header"), /position:\s*fixed;/);
    assert.match(block(".site-header"), /width:\s*var\(--sidebar-w\);/);
    assert.match(block(".page"), /margin-left:\s*var\(--sidebar-w\);/);
    assert.match(css, /@media \(max-width: 1023px\) \{\s*\.site-header \{[^}]*position: static;/);
    assert.match(header, /class="header-tools"/);
  });

  it("keeps recurring bill actions inside each row and aligned to shared columns", () => {
    assert.match(css, /\.bill-grid \{ display: grid; grid-template-columns: [^}]+\}/);
    assert.match(css, /\.bill-grid-head,\n\.bill-card \{[^}]*grid-template-columns: subgrid;/);
    assert.match(css, /\.bill-card \.row-actions \{[^}]*justify-content: flex-end;/);
    assert.match(index, /<article class="bill-card">[\s\S]*?<div class="row-actions">[\s\S]*?<\/article>/);
  });

  it("separates cashflow history cards from the next card below", () => {
    assert.match(block(".cashflow-history-grid"), /margin-bottom:\s*0\.95rem;/);
  });

  it("uses the stylized FinPath mark for app shell branding and favicon", () => {
    assert.match(header, /icon\('brand'\)/);
    assert.match(login, /icon\('brand'\)/);
    assert.match(css, /\.icon-brand/);
    assert.match(brandIcon, /viewBox="0 0 64 64"/);
    assert.match(favicon, /prefers-color-scheme: light/);
    assert.match(favicon, /#1f6b4a/);
    assert.match(favicon, /#17563b/);
  });

  it("places the Monthly Allocation chart beside compact bill links", () => {
    assert.match(block(".allocation-grid"), /grid-template-columns:\s*minmax\(180px, 220px\) minmax\(0, 1fr\) minmax\(0, 1fr\);/);
    assert.match(css, /@container \(max-width: 640px\)/);
    assert.match(block(".allocation-link"), /text-decoration:\s*none;/);
    assert.match(block(".allocation-list-left .allocation-link span"), /text-align:\s*left;/);
    assert.match(appScript, /if \(button\.tagName === "A"\) event\.preventDefault\(\);/);
  });

  it("keeps Monthly Allocation amount and label within the donut's inner circle", () => {
    assert.match(block(".donut-center"), /inset:\s*23%;/);
    assert.match(block(".donut-center"), /overflow:\s*hidden;/);
    assert.match(block(".donut-center strong"), /white-space:\s*nowrap;/);
    assert.match(block(".donut-center strong"), /font-size:\s*clamp\(1rem,\s*1\.7vw,\s*1\.6rem\);/);
    assert.match(appScript, /function fitDonutAmount\(amount\)/);
    assert.match(appScript, /amount\.style\.fontSize = `\$\{currentSize \* availableWidth \/ naturalWidth\}px`;/);
    assert.match(appScript, /donutResizeObserver\.observe\(wrap\)/);
  });

  it("distinguishes planned bills from available income with colors and icons", () => {
    assert.match(index, /class="allocation-bills"><%~ it\.icon\('bill'\) %>/);
    assert.match(index, /class="allocation-available"><%~ it\.icon\('balance'\) %>/);
    assert.match(block(".allocation-bills"), /color:\s*var\(--danger\);/);
    assert.match(block(".allocation-available"), /color:\s*var\(--green\);/);
    assert.match(block(".allocation-totals strong"), /display:\s*inline-flex;/);
  });

  it("gives the header month selector enough room to show the full month and year", () => {
    assert.match(block(".header-month input"), /width:\s*220px;/);
    assert.match(css, /@media \(max-width: 470px\)[\s\S]*?\.header-month input \{ width: 100%; \}/);
  });

  it("archives dismissed smart notifications instead of replaying them", () => {
    assert.match(appScript, /finpath-smart-alert-archive/);
    assert.match(appScript, /\/alerts\/" \+ encodeURIComponent\(id\) \+ "\/dismiss/);
    assert.match(appScript, /application\/x-www-form-urlencoded/);
    assert.match(appScript, /archiveAlert\(alert\.id\)/);
    assert.match(appScript, /hideArchivedAlert\(alert\.id\)/);
    assert.doesNotMatch(appScript, /startsWith\("finpath-smart-alert:"\).*removeItem/s);
  });

  it("opens hash-targeted modals for cross-page smart-alert actions", () => {
    assert.match(appScript, /window\.location\.href = action\.href \+ target/);
    assert.match(appScript, /window\.location\.hash/);
    assert.match(appScript, /function revealHashTarget\(target\)/);
    assert.match(appScript, /element\.tagName === "DETAILS"/);
    assert.match(appScript, /revealHashTarget\(window\.location\.hash\)/);
  });

  it("keeps the due-date radar visible on mobile", () => {
    const mobile = css.match(/@media \(max-width: 720px\) \{([\s\S]*?)\n\}/)?.[1] || "";
    assert.match(mobile, /\.focus-rail \.upcoming-card \{ display: block; \}/);
    const hidden = mobile.match(/([^{}]+)\{ display: none; \}/g) || [];
    assert.ok(hidden.every((rule) => !rule.includes("upcoming-card") && !rule.includes("focus-rail")), "the radar is never hidden on mobile");
  });

  it("places Monthly Statement across its full row", () => {
    assert.match(block(".statement-grid"), /grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  });

  it("keeps Month Captures summary cards visible while collapsed", () => {
    assert.match(block(".month-captures-card > summary > .month-captures-summary"), /display:\s*grid;/);
    assert.match(css, /\.month-captures-card > summary \.trend-summary \{ margin-top:\s*0\.65rem; \}/);
    assert.match(block(".month-captures-history"), /margin-top:\s*0;/);
  });

  it("keeps the Focus main column and due-date rail side by side on desktop", () => {
    assert.match(block(".content-layout"), /grid-template-columns:\s*minmax\(0, 1fr\) minmax\(320px, 380px\);/);
    assert.match(css, /@media \(max-width: 1240px\) \{\s*\.content-layout \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    assert.match(index, /<aside class="content-rail focus-rail"[\s\S]*id="upcomingBills"/);
  });

  it("self-hosts the serif display and sans fonts with their licenses", () => {
    assert.match(css, /@font-face \{[^}]*font-family: "DM Serif Display";[^}]*url\("\/fonts\/dm-serif-display-latin-400-normal\.woff2"\)/);
    assert.match(css, /@font-face \{[^}]*font-family: "DM Sans";[^}]*url\("\/fonts\/dm-sans-latin-wght-normal\.woff2"\)/);
    assert.match(block("body"), /font-family:\s*var\(--font-sans\);/);
    assert.match(css, /h1, h2, \.display \{\s*font-family: var\(--font-display\);/);
    for (const file of ["dm-serif-display-latin-400-normal.woff2", "dm-sans-latin-wght-normal.woff2", "OFL-DM-Serif-Display.txt", "OFL-DM-Sans.txt"]) {
      assert.ok(readFileSync(join(root, "public", "fonts", file)).length > 1000, `${file} ships with the app`);
    }
  });

  it("defaults to the light sage theme and keeps a saved dark choice from flashing", () => {
    const themeInit = readFileSync(join(root, "public", "theme-init.js"), "utf8");
    assert.match(themeInit, /=== "dark" \? "dark" : "light"/);
    assert.match(appScript, /storedTheme === "dark" \? "dark" : "light"/);
    assert.match(appScript, /finpath:themechange/);
    assert.match(readFileSync(join(root, "views", "partials", "assets.eta"), "utf8"), /^\s*<script src="\/theme-init\.js/);
  });

  it("defines a chart palette for each theme and features the first KPI tile", () => {
    const light = varsFor(":root");
    const dark = { ...light, ...varsFor('html[data-theme="dark"]') };
    for (const theme of [light, dark]) {
      for (const slot of [1, 2, 3, 4, 5, 6]) assert.match(theme[`series-${slot}`], /^#[0-9a-f]{6}$/i, `series-${slot} is set`);
    }
    assert.notEqual(light["series-2"], dark["series-2"], "dark mode uses its own selected steps");
    assert.match(css, /\.feature-first > \.stat:first-child,\n\.stat\.feature \{[^}]*background: var\(--ink\);/);
  });
});
