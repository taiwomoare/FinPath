# FinPath

FinPath is a personal finance dashboard for one household that you run on your own computer. It uses Node.js, Express, Eta templates, and the SQLite database built into Node, so there is no separate database to install.

It keeps track of:

- Credit cards and buy now, pay later plans: balances, payments, APRs, utilization, due dates, and statement dates.
- Income and spending by month, and how much is left after bills.
- Recurring bills, with paid and unpaid status for each month.
- A car loan: balance, payments, mileage, warranty, service dates, and add-on contracts.
- A debt payoff plan. You pick avalanche (highest APR first) or snowball (smallest balance first), add an extra monthly payment if you like, and FinPath projects your debt-free date and the interest you save.

Charts show the payoff path, six months of income against spending, spending by category, and the car loan balance over time. An optional news panel pulls a few US finance headlines and vehicle recalls from public feeds.

New installs start with a made-up sample household so the screens aren't empty: $5,850 a month take-home pay, an apartment, five common US credit cards, an Affirm plan, and a 2023 Honda CR-V loan. You can change or delete all of it.

## Get it running

You need Node.js 22.13 or newer. The current LTS from <https://nodejs.org> works on Windows, macOS, and Linux.

```bash
git clone https://github.com/taiwomoare/FinPath.git
cd FinPath
npm install
npm run dev
```

Open <http://localhost:4280> and click **Use localhost pass**.

In this dev mode:

- Google sign-in is skipped, but only for connections from the same computer.
- The server only listens on `127.0.0.1`, so other devices on your network can't reach it.
- Your data is saved in `data/finance.sqlite`. Git ignores that folder, so it never gets uploaded.

To start over with fresh sample data, stop the app and delete the `data/finance.sqlite*` files.

## Updating

To get the latest version, stop the app and run:

```bash
git pull
npm install
npm run dev
```

Your data stays where it is. FinPath updates its own tables when it starts. See [CHANGELOG.md](CHANGELOG.md) for what changed in each release.

## Put in your own numbers

The **FAQ & setup** page in the sidebar walks through this step by step. In short:

1. On **Debt**, add your cards and loans with **Add new**, then delete the sample accounts.
2. On **Cashflow**, set your payday with **Update income date** and log this month's pay.
3. On **Focus**, add your recurring bills and enter the cash you're starting the month with.
4. On **Vehicle**, enter your loan and warranty details, or hide that page's sections if you don't have a car loan. Name the vehicle as year, make, and model (for example `2021 Toyota RAV4`) so recall lookups match your car.

Every page has a **Settings** button for showing or hiding its sections. The sidebar has a light and dark theme switch.

## Use it from your phone (Google sign-in)

Outside dev mode, FinPath requires Google sign-in and lets in exactly one Google account.

1. In Google Cloud Console, create an OAuth 2.0 client of type **Web application**.
2. Add `https://<your-host>/auth/google/callback` as an authorized redirect URI. Google only allows plain `http` for `localhost`.
3. Set the environment variables below (`.env.example` lists them), then run `npm start`.

```bash
export ALLOWED_EMAIL=you@example.com
export GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
export GOOGLE_CLIENT_SECRET=your-client-secret
export SESSION_SECRET="$(node -e "console.log(require('crypto').randomBytes(48).toString('base64'))")"
export APP_BASE_URL=https://finpath.your-domain.example
npm start
```

To reach it from a phone, put it behind an HTTPS reverse proxy or tunnel (Caddy, nginx, Cloudflare Tunnel, and Tailscale Serve all work) and use that address as `APP_BASE_URL`.

On Windows there are two optional helper scripts. `scripts/Configure-MobileAccess.ps1` asks for your Google client values and saves the secrets in `data/auth-config.local.json`, encrypted with Windows DPAPI. `scripts/Start-MobileAccess.ps1` reads them back and starts the server.

### Environment variables

| Variable | Default | What it does |
|---|---|---|
| `ALLOWED_EMAIL` | `user@example.com` | The one Google account that can sign in. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | none | Your Google OAuth web client. |
| `SESSION_SECRET` | none | Signs the session cookie. At least 32 characters. |
| `APP_BASE_URL` | none | The address people use to open the app. Must be HTTPS unless it's localhost. |
| `PORT` | `8000` | Port to listen on. |
| `HOST` | all interfaces (`127.0.0.1` in dev mode) | Address to listen on. |
| `DB_PATH` | `data/finance.sqlite` | Where the database file lives. |
| `NEWS_DISABLED` | off | Set to `1` to turn off the news and recall lookups. |
| `LOCAL_PASS` | off | Set to `true` for the localhost sign-in. Only works when `APP_BASE_URL` is on localhost. |

## Tests

```bash
npm test                          # unit and server tests
npx playwright install chromium   # once, before the browser tests
npm run test:e2e                  # browser tests on desktop and phone sizes
```

The browser tests start their own server on port 4199 with a temporary database and news turned off, so they never touch your data. They open every page and dialog, fill in and submit every form, and fail on any console error, blocked request, or security policy violation.

## Security

- A strict Content Security Policy. Every script, style, font, and chart file is served by the app itself, with no inline scripts or styles.
- Google sign-in is checked on the server and limited to one verified email. Sessions use signed, expiring cookies.
- Every form that changes data has a CSRF token. Cookies are `HttpOnly` and `SameSite=Strict`, and become `Secure` with HSTS when `APP_BASE_URL` uses HTTPS.
- Inputs are validated and length-limited, SQL is parameterized, and template output is escaped.

## Your data

Everything is stored in the one SQLite file at `DB_PATH`. Nothing leaves your computer except the optional news and recall lookups, which only send public search terms such as your car's make and model. To back up, copy that file while the app is stopped. Never commit the `data/` folder. The `.gitignore` already leaves it out.

## Disclaimer

FinPath is a personal tracking tool, not financial, legal, or tax advice. Payoff dates, interest figures, and projections are estimates based on the numbers you enter, and they can differ from what your lender or bank reports. Check important figures against your statements, and talk to a qualified professional before making major financial decisions.

You run your own copy, and your data stays on your computer. The people who make FinPath never receive, see, or store it, and can't recover it if it's lost. You're responsible for your own backups, for securing your setup, and for how you use the app.

Google sign-in, the news feeds, and the NHTSA recall lookup are outside services with their own terms and privacy policies.

The sample data uses real product names, such as Chase Freedom Unlimited, Citi Double Cash, Amex Blue Cash Everyday, Target Circle Card, Affirm, and Honda CR-V, only as realistic examples. FinPath isn't affiliated with or endorsed by any of these companies, all trademarks belong to their owners, and the sample balances and rates are made up.

FinPath is provided "as is", without warranty of any kind, as described in the [MIT license](LICENSE).

## License

FinPath is released under the [MIT license](LICENSE).

It uses two outside components with their own licenses:

- [ApexCharts](https://apexcharts.com) draws the charts. `npm install` downloads it, and your own server sends it to the browser. It is not covered by FinPath's MIT license. Its [license](https://github.com/apexcharts/apexcharts.js/blob/main/LICENSE.md) (also in `node_modules/apexcharts/LICENSE.md`) is free for individuals and for organizations under US$2 million in yearly revenue. Larger organizations need a paid license from ApexCharts.
- The DM Serif Display and DM Sans fonts in `public/fonts` are under the SIL Open Font License 1.1. The license files are in the same folder.
