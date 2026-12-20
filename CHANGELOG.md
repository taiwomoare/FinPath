# Changelog

What's new in each FinPath release. To update your copy, see [Updating](README.md#updating) in the README.

## 1.1.1 (December 2026)

Security fixes found by GitHub code scanning. Updating is recommended for everyone.

### Fixed

- **Sign-in redirect.** A crafted sign-in link could send you to another website after you signed in. FinPath now only returns you to its own pages.
- **Request limits.** FinPath now slows down any single address that sends more than 600 requests a minute, which protects sign-in and file downloads from floods. Normal use never comes close, and page styles, scripts, and icons don't count toward the limit.
- **News text.** Headlines that were encoded twice by a feed are now decoded once, the way the feed meant them.

### Updating from 1.1.0

Run `npm install` after pulling, because this release adds one package (`express-rate-limit`).

## 1.1.0 (December 2026)

This release is about getting your spending into FinPath faster and tracking it the way you actually get paid.

### New

**Import spending from Excel or CSV.** On Cashflow, choose **Import file** in Spending history and drop in a `.xlsx` or `.csv` file. Your sheet only needs three columns: Date, Description, and Amount. A Category column is used if you have one. Bank exports from Chase, Capital One and others work as they are.

- Before anything is saved, you get a review page. You can fix any date, description, category, or amount right in the list, and pick an existing category or type a new one.
- Rows already in FinPath are skipped. Rows that look like something you typed in by hand are held back as possible duplicates until you tick the box to include them.
- Budget trackers with short dates such as "1st Nov" or just "27th" work too. FinPath takes the month from the file name, such as "Nov 2026 Budget Tracker.xlsx", or from the month you pick.
- **Undo import** removes only the rows that came from that file. Your last five imports stay listed in the import window, each with its own Undo button.
- You can still edit expenses after they're imported.

**Track Cashflow by pay cycle.** Choose **Tracking period** on Cashflow and switch from calendar months to pay cycles. Enter the day your cycle usually starts, for example the 23rd, and December becomes Nov 23 to Dec 22. Each cycle is named after the month it ends in.

- When payroll moves because of a holiday, a weekend, or an early-pay bank, change that one cycle's start and end dates. The cycles on either side adjust on their own.
- Totals, charts, trends, and the spending list all follow the cycle. Focus and Debt still use calendar months.

**Clear a month and start over.** Loaded a file into the wrong month? Choose **Clear month** in Spending history. FinPath shows how many expenses and what total it will delete, and nothing changes until you confirm. Income and bills stay.

### Changed

- The spending list's "Note" column is now called "Description", to match spreadsheets.
- The FAQ has new answers on importing, spreadsheet layout, short dates, duplicates, undo, pay cycles, and clearing a month.

### Updating from 1.0.0

Your data carries over. FinPath adds the new tables it needs the first time it starts. Run `npm install` after pulling, because this release adds one package (`multer`, for file uploads).

## 1.0.0 (December 2026)

First public release.
