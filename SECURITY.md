# Security policy

FinPath holds people's financial details, so security reports are welcome and taken seriously.

## Supported versions

Only the latest release gets security fixes. If you're on an older version, update first and check whether the problem is still there. See [Updating](README.md#updating) in the README.

| Version | Security fixes |
|---|---|
| 1.1.x (latest) | Yes |
| 1.0.x and older | No, please update |

## Reporting a vulnerability

**Please don't open a public issue, discussion, or pull request for a security problem.** Report it privately instead:

1. Go to the [Security tab](https://github.com/taiwomoare/FinPath/security) of this repository.
2. Choose **Report a vulnerability**.
3. Fill in the form. Only the maintainer can see it.

Helpful things to include:

- What the problem is and what someone could do with it.
- Steps to reproduce it, starting from a fresh `npm run dev` if you can.
- The FinPath version (in `package.json`) and your Node.js version.
- Whether it needs a signed-in user, or works for anyone who can reach the app.

Please use the sample data or made-up numbers in your report, never your real financial details.

## What happens next

- You'll get a reply once the report has been read, usually within a week.
- If it's confirmed, a fix is prepared privately and released as a new version, with the issue described in [CHANGELOG.md](CHANGELOG.md).
- You'll be credited in the release notes unless you'd rather stay anonymous.

Please give a reasonable amount of time for a fix before talking about the issue publicly.

## In scope

Problems in FinPath's own code, for example:

- Getting in without signing in, or as a different Google account than `ALLOWED_EMAIL`.
- Reading or changing data from another site (CSRF, XSS, open redirects).
- Uploaded spreadsheets that crash the server or reach files they shouldn't.
- Secrets or session cookies leaking.

## Out of scope

- Vulnerabilities in a dependency that already have a public advisory. Dependabot tracks those, and fixes arrive as updates.
- Problems that need someone who already controls the computer running FinPath, or its `data/` folder.
- Running FinPath in a way the README warns against, such as exposing it to the internet without HTTPS, or turning on `LOCAL_PASS` for anything other than local development.

## Keeping your own copy safe

- Keep FinPath up to date. Watch this repository for releases (**Watch → Custom → Releases**) to hear about fixes.
- Use HTTPS whenever the app is reachable from other devices, and a long random `SESSION_SECRET`.
- Never commit your `data/` folder, `.env` file, or Google client secret.

For how FinPath protects itself, see [Security](README.md#security) in the README.
