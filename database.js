import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Sample data for one US household. Everything here is fictional and exists only so a fresh
// install has something to explore; replace it with your own numbers from the app's forms.
// Columns: slug, name, balance (cents), color, credit limit (cents), APR, minimum (cents),
// payment due day, statement close day, autopay.
const seedDebts = [
  ["chase-freedom-unlimited", "Chase Freedom Unlimited", 428000, "#3b82f6", 800000, 24.49, 12000, 18, 22, 0],
  ["citi-double-cash", "Citi Double Cash", 291540, "#a855f7", 650000, 22.99, 8500, 21, 25, 0],
  ["amex-blue-cash-everyday", "Amex Blue Cash Everyday", 164075, "#14b8a6", 500000, 20.24, 5500, 25, 28, 0],
  ["target-circle-card", "Target Circle Card", 61230, "#ec4899", 150000, 29.95, 3500, 12, 16, 0],
  ["discover-it-cash-back", "Discover it Cash Back", 31850, "#fbbf24", 300000, 17.99, 2500, 9, 13, 0],
  ["affirm", "Affirm", 48000, "#84cc16", 100000, 0, 8000, 15, 15, 1],
];

// Monthly spending plan (cents), captured on the first of the sample month.
const seedSpending = [
  ["Rent", 165000],
  ["Groceries", 64000],
  ["Debt payoff plan", 60000],
  ["Savings", 30000],
  ["Utilities", 21000],
  ["Dining out", 18000],
  ["Gas", 16000],
  ["Car insurance", 13800],
  ["Medical", 12000],
  ["Phone", 8500],
  ["Internet", 6500],
  ["Streaming & apps", 4200],
];

// History months (offset from the seed month) and any side income that month.
const seedHistory = [[-5, 0], [-4, 0], [-3, 32000], [-2, 0], [-1, 24000]];
// Per-category multipliers for the five history months, oldest first; other categories repeat the plan.
const seedVariation = {
  Groceries: [0.94, 1.03, 0.97, 1.08, 1.12],
  "Dining out": [1.2, 0.85, 1.1, 0.9, 1.35],
  Gas: [1.08, 1.12, 0.95, 0.9, 1.0],
  Utilities: [1.18, 1.25, 1.05, 0.9, 1.02],
  Medical: [0.4, 1.6, 0.3, 0.75, 1.1],
};

// Columns: name, category, amount (cents), due day, frequency, autopay, note.
const seedBills = [
  ["Rent", "Housing", 165000, 1, "monthly", 1, "Apartment rent"],
  ["Utilities", "Home", 21000, 10, "monthly", 0, "Electric, gas, and water"],
  ["Car insurance", "Vehicle", 13800, 12, "monthly", 1, "Auto policy"],
  ["Internet", "Home", 6500, 15, "monthly", 1, "Home broadband"],
  ["Streaming & apps", "Lifestyle", 4200, 20, "monthly", 1, "Streaming and app subscriptions"],
  ["Phone", "Home", 8500, 22, "monthly", 1, "Two-line mobile plan"],
];

const seedVehicle = {
  name: "2023 Honda CR-V",
  trim: "EX AWD",
  balanceCents: 1685000,
  apr: 6.39,
  monthlyPaymentCents: 46218,
  paymentDay: 16,
};

function seedMonthKey(date, offsetMonths = 0) {
  const shifted = new Date(date.getFullYear(), date.getMonth() + offsetMonths, 1);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}`;
}

function seedDay(date, offsetMonths, day) {
  return `${seedMonthKey(date, offsetMonths)}-${String(day).padStart(2, "0")}`;
}

function seedShiftDays(date, days) {
  const shifted = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}-${String(shifted.getDate()).padStart(2, "0")}`;
}

function toObject(row) {
  return row ? { ...row } : null;
}

function columnExists(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((entry) => entry.name === column);
}

function nextMonthKey(monthKey) {
  const [year, month] = monthKey.split("-").map(Number);
  const next = new Date(Date.UTC(year, month, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export function openStore(filename, { seedDate = new Date() } = {}) {
  const seedAt = seedDate instanceof Date && !Number.isNaN(seedDate.valueOf()) ? seedDate : new Date(seedDate);
  if (filename !== ":memory:") {
    mkdirSync(dirname(filename), { recursive: true });
  }

  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS debt_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0),
      color TEXT NOT NULL,
      credit_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_cents >= 0),
      apr REAL NOT NULL DEFAULT 0 CHECK (apr >= 0),
      minimum_payment_cents INTEGER NOT NULL DEFAULT 0 CHECK (minimum_payment_cents >= 0),
      payment_due_day INTEGER NOT NULL DEFAULT 1 CHECK (payment_due_day BETWEEN 1 AND 31),
      statement_close_day INTEGER NOT NULL DEFAULT 1 CHECK (statement_close_day BETWEEN 1 AND 31),
      autopay INTEGER NOT NULL DEFAULT 0 CHECK (autopay IN (0, 1)),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS debt_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES debt_accounts(id),
      activity_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      activity_type TEXT NOT NULL CHECK (activity_type IN ('payment', 'balance_update')),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS income_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      entry_date TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS spending_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      entry_date TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS vehicle_loan (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL,
      trim TEXT NOT NULL,
      balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0),
      balance_as_of TEXT NOT NULL,
      apr REAL NOT NULL,
      monthly_payment_cents INTEGER NOT NULL,
      maturity_date TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vehicle_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      current_mileage INTEGER NOT NULL DEFAULT 0 CHECK (current_mileage >= 0),
      mileage_as_of TEXT NOT NULL DEFAULT '',
      warranty_miles INTEGER NOT NULL DEFAULT 0 CHECK (warranty_miles >= 0),
      warranty_end_date TEXT NOT NULL DEFAULT '',
      powertrain_miles INTEGER NOT NULL DEFAULT 0 CHECK (powertrain_miles >= 0),
      powertrain_end_date TEXT NOT NULL DEFAULT '',
      next_service_date TEXT NOT NULL DEFAULT '',
      next_service_mileage INTEGER NOT NULL DEFAULT 0 CHECK (next_service_mileage >= 0),
      next_service_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (next_service_cost_cents >= 0),
      financed_model TEXT NOT NULL DEFAULT '',
      amount_borrowed_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_borrowed_cents >= 0),
      loan_term_months INTEGER NOT NULL DEFAULT 0 CHECK (loan_term_months >= 0),
      scheduled_interest_cents INTEGER NOT NULL DEFAULT 0 CHECK (scheduled_interest_cents >= 0),
      service_contract_cents INTEGER NOT NULL DEFAULT 0 CHECK (service_contract_cents >= 0),
      gap_insurance_cents INTEGER NOT NULL DEFAULT 0 CHECK (gap_insurance_cents >= 0),
      glasscoat_cents INTEGER NOT NULL DEFAULT 0 CHECK (glasscoat_cents >= 0),
      key_replacement_cents INTEGER NOT NULL DEFAULT 0 CHECK (key_replacement_cents >= 0),
      vin TEXT NOT NULL DEFAULT '',
      service_contract_provider TEXT NOT NULL DEFAULT '',
      service_contract_obligor TEXT NOT NULL DEFAULT '',
      service_contract_plan TEXT NOT NULL DEFAULT '',
      service_contract_deductible_cents INTEGER NOT NULL DEFAULT 0 CHECK (service_contract_deductible_cents >= 0),
      service_contract_contract_date TEXT NOT NULL DEFAULT '',
      service_contract_plain_english TEXT NOT NULL DEFAULT '',
      gap_provider TEXT NOT NULL DEFAULT '',
      gap_plain_english TEXT NOT NULL DEFAULT '',
      key_provider TEXT NOT NULL DEFAULT '',
      key_contract_date TEXT NOT NULL DEFAULT '',
      key_plan TEXT NOT NULL DEFAULT '',
      key_vehicle_type TEXT NOT NULL DEFAULT '',
      key_roadside_phone TEXT NOT NULL DEFAULT '',
      key_admin_phone TEXT NOT NULL DEFAULT '',
      key_plain_english TEXT NOT NULL DEFAULT '',
      glasscoat_provider TEXT NOT NULL DEFAULT '',
      glasscoat_applied_date TEXT NOT NULL DEFAULT '',
      glasscoat_application_mileage INTEGER NOT NULL DEFAULT 0 CHECK (glasscoat_application_mileage >= 0),
      glasscoat_warranty_number TEXT NOT NULL DEFAULT '',
      glasscoat_plain_english TEXT NOT NULL DEFAULT '',
      basic_warranty_years INTEGER NOT NULL DEFAULT 0 CHECK (basic_warranty_years >= 0),
      powertrain_warranty_years INTEGER NOT NULL DEFAULT 0 CHECK (powertrain_warranty_years >= 0),
      service_contract_years INTEGER NOT NULL DEFAULT 0 CHECK (service_contract_years >= 0),
      service_contract_miles INTEGER NOT NULL DEFAULT 0 CHECK (service_contract_miles >= 0),
      covered_until_note TEXT NOT NULL DEFAULT '',
      contract_plain_english TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS vehicle_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      principal_cents INTEGER NOT NULL DEFAULT 0 CHECK (principal_cents >= 0),
      status TEXT NOT NULL CHECK (status IN ('scheduled', 'completed')),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS monthly_bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
      frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'quarterly', 'annual')),
      autopay INTEGER NOT NULL DEFAULT 0 CHECK (autopay IN (0, 1)),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS bill_month_status (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_id INTEGER NOT NULL REFERENCES monthly_bills(id) ON DELETE CASCADE,
      month_key TEXT NOT NULL CHECK (month_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
      due_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('paid', 'ignored')),
      paid_at TEXT NOT NULL DEFAULT '',
      ignored_until TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (bill_id, month_key)
    );
    CREATE TABLE IF NOT EXISTS bill_amount_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_id INTEGER NOT NULL REFERENCES monthly_bills(id) ON DELETE CASCADE,
      month_key TEXT NOT NULL CHECK (month_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (bill_id, month_key)
    );
    CREATE TABLE IF NOT EXISTS workflow_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS monthly_statements (
      month_key TEXT PRIMARY KEY CHECK (month_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
      previous_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (previous_balance_cents >= 0),
      previous_balance_as_of TEXT NOT NULL DEFAULT '',
      income_cents INTEGER NOT NULL CHECK (income_cents >= 0),
      vehicle_balance_cents INTEGER NOT NULL CHECK (vehicle_balance_cents >= 0),
      vehicle_balance_as_of TEXT NOT NULL,
      vehicle_payment_cents INTEGER NOT NULL CHECK (vehicle_payment_cents >= 0),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS daily_news_items (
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
    CREATE TABLE IF NOT EXISTS smart_alert_dismissals (
      alert_id TEXT PRIMARY KEY,
      dismissed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const dailyNewsSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'daily_news_items'").get()?.sql || "";
  const dailyNewsNextExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'daily_news_items_next'").get();
  if (dailyNewsSchema.includes("rank BETWEEN 1 AND 5")) {
    if (dailyNewsNextExists) {
      db.exec(`
        DROP TABLE daily_news_items;
        ALTER TABLE daily_news_items_next RENAME TO daily_news_items;
      `);
    } else {
      db.exec(`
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
        INSERT OR IGNORE INTO daily_news_items_next
          (id, tab, date_key, rank, title, summary, url, source, published_at, importance, score, created_at)
        SELECT id, tab, date_key, rank, title, summary, url, source, published_at, importance, score, created_at
        FROM daily_news_items;
        DROP TABLE daily_news_items;
        ALTER TABLE daily_news_items_next RENAME TO daily_news_items;
      `);
    }
  }
  const migratedDailyNewsSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'daily_news_items'").get()?.sql || "";
  if (migratedDailyNewsSchema.includes("rank BETWEEN 1 AND 50") && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'daily_news_items_next'").get()) {
    db.exec("DROP TABLE IF EXISTS daily_news_items_next;");
  }

  if (!columnExists(db, "monthly_statements", "previous_balance_cents")) {
    db.exec("ALTER TABLE monthly_statements ADD COLUMN previous_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (previous_balance_cents >= 0)");
  }
  if (!columnExists(db, "monthly_statements", "previous_balance_as_of")) {
    db.exec("ALTER TABLE monthly_statements ADD COLUMN previous_balance_as_of TEXT NOT NULL DEFAULT ''");
  }
  if (!columnExists(db, "debt_accounts", "credit_limit_cents")) {
    db.exec("ALTER TABLE debt_accounts ADD COLUMN credit_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_cents >= 0)");
  }
  if (!columnExists(db, "debt_accounts", "apr")) {
    db.exec("ALTER TABLE debt_accounts ADD COLUMN apr REAL NOT NULL DEFAULT 0 CHECK (apr >= 0)");
  }
  if (!columnExists(db, "debt_accounts", "minimum_payment_cents")) {
    db.exec("ALTER TABLE debt_accounts ADD COLUMN minimum_payment_cents INTEGER NOT NULL DEFAULT 0 CHECK (minimum_payment_cents >= 0)");
  }
  if (!columnExists(db, "debt_accounts", "payment_due_day")) {
    db.exec("ALTER TABLE debt_accounts ADD COLUMN payment_due_day INTEGER NOT NULL DEFAULT 1 CHECK (payment_due_day BETWEEN 1 AND 31)");
  }
  if (!columnExists(db, "debt_accounts", "statement_close_day")) {
    db.exec("ALTER TABLE debt_accounts ADD COLUMN statement_close_day INTEGER NOT NULL DEFAULT 1 CHECK (statement_close_day BETWEEN 1 AND 31)");
  }
  if (!columnExists(db, "debt_accounts", "autopay")) {
    db.exec("ALTER TABLE debt_accounts ADD COLUMN autopay INTEGER NOT NULL DEFAULT 0 CHECK (autopay IN (0, 1))");
  }
  if (!columnExists(db, "debt_accounts", "note")) {
    db.exec("ALTER TABLE debt_accounts ADD COLUMN note TEXT NOT NULL DEFAULT ''");
  }
  if (!columnExists(db, "bill_month_status", "ignored_until")) {
    db.exec("ALTER TABLE bill_month_status ADD COLUMN ignored_until TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    INSERT OR IGNORE INTO bill_amount_history (bill_id, month_key, amount_cents)
    SELECT b.id, s.month_key, b.amount_cents
    FROM monthly_bills b
    CROSS JOIN monthly_statements s
  `);
  const vehicleProfileColumns = [
    ["financed_model", "TEXT NOT NULL DEFAULT ''"],
    ["amount_borrowed_cents", "INTEGER NOT NULL DEFAULT 0 CHECK (amount_borrowed_cents >= 0)"],
    ["loan_term_months", "INTEGER NOT NULL DEFAULT 0 CHECK (loan_term_months >= 0)"],
    ["scheduled_interest_cents", "INTEGER NOT NULL DEFAULT 0 CHECK (scheduled_interest_cents >= 0)"],
    ["service_contract_cents", "INTEGER NOT NULL DEFAULT 0 CHECK (service_contract_cents >= 0)"],
    ["gap_insurance_cents", "INTEGER NOT NULL DEFAULT 0 CHECK (gap_insurance_cents >= 0)"],
    ["glasscoat_cents", "INTEGER NOT NULL DEFAULT 0 CHECK (glasscoat_cents >= 0)"],
    ["key_replacement_cents", "INTEGER NOT NULL DEFAULT 0 CHECK (key_replacement_cents >= 0)"],
    ["vin", "TEXT NOT NULL DEFAULT ''"],
    ["service_contract_provider", "TEXT NOT NULL DEFAULT ''"],
    ["service_contract_obligor", "TEXT NOT NULL DEFAULT ''"],
    ["service_contract_plan", "TEXT NOT NULL DEFAULT ''"],
    ["service_contract_deductible_cents", "INTEGER NOT NULL DEFAULT 0 CHECK (service_contract_deductible_cents >= 0)"],
    ["service_contract_contract_date", "TEXT NOT NULL DEFAULT ''"],
    ["service_contract_plain_english", "TEXT NOT NULL DEFAULT ''"],
    ["gap_provider", "TEXT NOT NULL DEFAULT ''"],
    ["gap_plain_english", "TEXT NOT NULL DEFAULT ''"],
    ["key_provider", "TEXT NOT NULL DEFAULT ''"],
    ["key_contract_date", "TEXT NOT NULL DEFAULT ''"],
    ["key_plan", "TEXT NOT NULL DEFAULT ''"],
    ["key_vehicle_type", "TEXT NOT NULL DEFAULT ''"],
    ["key_roadside_phone", "TEXT NOT NULL DEFAULT ''"],
    ["key_admin_phone", "TEXT NOT NULL DEFAULT ''"],
    ["key_plain_english", "TEXT NOT NULL DEFAULT ''"],
    ["glasscoat_provider", "TEXT NOT NULL DEFAULT ''"],
    ["glasscoat_applied_date", "TEXT NOT NULL DEFAULT ''"],
    ["glasscoat_application_mileage", "INTEGER NOT NULL DEFAULT 0 CHECK (glasscoat_application_mileage >= 0)"],
    ["glasscoat_warranty_number", "TEXT NOT NULL DEFAULT ''"],
    ["glasscoat_plain_english", "TEXT NOT NULL DEFAULT ''"],
    ["basic_warranty_years", "INTEGER NOT NULL DEFAULT 0 CHECK (basic_warranty_years >= 0)"],
    ["powertrain_warranty_years", "INTEGER NOT NULL DEFAULT 0 CHECK (powertrain_warranty_years >= 0)"],
    ["service_contract_years", "INTEGER NOT NULL DEFAULT 0 CHECK (service_contract_years >= 0)"],
    ["service_contract_miles", "INTEGER NOT NULL DEFAULT 0 CHECK (service_contract_miles >= 0)"],
  ];
  for (const [column, definition] of vehicleProfileColumns) {
    if (!columnExists(db, "vehicle_profile", column)) {
      db.exec(`ALTER TABLE vehicle_profile ADD COLUMN ${column} ${definition}`);
    }
  }

  // Spreadsheet imports: rows wait here as "pending" until confirmed, then the record stays for undo.
  db.exec(`
    CREATE TABLE IF NOT EXISTS spending_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'imported', 'undone')),
      payload TEXT NOT NULL DEFAULT '{}',
      entry_count INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL DEFAULT 0,
      first_date TEXT NOT NULL DEFAULT '',
      last_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      imported_at TEXT NOT NULL DEFAULT ''
    );
  `);
  if (!columnExists(db, "spending_entries", "import_id")) {
    db.exec("ALTER TABLE spending_entries ADD COLUMN import_id INTEGER");
  }
  db.prepare("DELETE FROM spending_imports WHERE status = 'pending' AND created_at < datetime('now', '-1 day')").run();

  const count = db.prepare("SELECT COUNT(*) AS count FROM debt_accounts").get().count;
  if (count === 0) {
    db.exec("BEGIN");
    try {
      const debtInsert = db.prepare(
        `INSERT INTO debt_accounts
          (slug, name, balance_cents, color, credit_limit_cents, apr, minimum_payment_cents, payment_due_day, statement_close_day, autopay)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const debt of seedDebts) debtInsert.run(...debt);

      db.prepare(
        "INSERT INTO income_entries (source, amount_cents, entry_date, note) VALUES (?, ?, ?, ?)",
      ).run("Household take-home pay", 585000, seedDay(seedAt, 0, 1), "Sample paycheck: replace with your own");

      const spendingInsert = db.prepare(
        "INSERT INTO spending_entries (category, amount_cents, entry_date, note) VALUES (?, ?, ?, ?)",
      );
      for (const spending of seedSpending) {
        spendingInsert.run(...spending, seedDay(seedAt, 0, 1), "Sample monthly plan");
      }
      // Five earlier sample months so trend charts have a believable history to draw.
      const incomeInsert = db.prepare(
        "INSERT INTO income_entries (source, amount_cents, entry_date, note) VALUES (?, ?, ?, ?)",
      );
      for (const [offset, sideIncome] of seedHistory) {
        incomeInsert.run("Household take-home pay", 585000, seedDay(seedAt, offset, 1), "Sample paycheck");
        if (sideIncome) incomeInsert.run("Weekend side gig", sideIncome, seedDay(seedAt, offset, 18), "Sample extra income");
        for (const [category, amountCents] of seedSpending) {
          const scaled = Math.round((amountCents * (seedVariation[category]?.[offset + 5] ?? 1)) / 100) * 100;
          spendingInsert.run(category, scaled, seedDay(seedAt, offset, 1), "Sample month");
        }
      }

      const seedYear = seedAt.getFullYear();
      db.prepare(`
        INSERT INTO vehicle_loan
          (id, name, trim, balance_cents, balance_as_of, apr, monthly_payment_cents, maturity_date)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        seedVehicle.name,
        seedVehicle.trim,
        seedVehicle.balanceCents,
        seedDay(seedAt, 0, 1),
        seedVehicle.apr,
        seedVehicle.monthlyPaymentCents,
        `${seedYear + 4}-06-16`,
      );
      db.prepare(`
        INSERT INTO vehicle_profile
          (id, current_mileage, mileage_as_of, warranty_miles, warranty_end_date, powertrain_miles, powertrain_end_date, next_service_date, next_service_mileage, next_service_cost_cents, financed_model, amount_borrowed_cents, loan_term_months, scheduled_interest_cents, service_contract_cents, gap_insurance_cents, glasscoat_cents, key_replacement_cents, vin, service_contract_provider, service_contract_obligor, service_contract_plan, service_contract_deductible_cents, service_contract_contract_date, service_contract_plain_english, gap_provider, gap_plain_english, key_provider, key_contract_date, key_plan, key_vehicle_type, key_roadside_phone, key_admin_phone, key_plain_english, glasscoat_provider, glasscoat_applied_date, glasscoat_application_mileage, glasscoat_warranty_number, glasscoat_plain_english, basic_warranty_years, powertrain_warranty_years, service_contract_years, service_contract_miles, covered_until_note, contract_plain_english)
        VALUES (1, @currentMileage, @mileageAsOf, 36000, @warrantyEnd, 60000, @powertrainEnd, @nextServiceDate, 27500, 9500, @financedModel, 2650000, 60, 455000, 189500, 59500, 39900, 29900, 'SAMPLEVIN00000001', 'Sample Service Contract Co.', 'Sample Obligor LLC', 'Platinum 7yr / 100k', 10000, @contractDate, 'Covers listed mechanical and electrical repairs after the factory warranty, minus a $100 deductible per visit. Maintenance, wear items, and damage are not covered.', 'Sample GAP Insurance Co.', 'If the vehicle is totaled or stolen, GAP pays the difference between the insurance payout and the loan balance, up to the policy limit.', 'Sample Key Protection Co.', @contractDate, 'Key replacement 5yr', 'Smart key', '555-010-0100', '555-010-0101', 'Replaces lost or damaged keys and fobs up to the plan limit. Call the roadside number first.', 'Sample Paint Protection Co.', @contractDate, 12, 'SAMPLE-PP-0001', 'Paint and fabric protection applied at delivery. Claims require the warranty number and photos.', 3, 5, 7, 100000, 'Basic warranty: 3 years / 36,000 miles. Powertrain: 5 years / 60,000 miles. Service contract: 7 years / 100,000 miles.', 'Simple-interest auto loan. No prepayment penalty; extra payments reduce principal. Late fee after a 10-day grace period.')
      `).run({
        currentMileage: 24600,
        mileageAsOf: seedDay(seedAt, 0, 1),
        warrantyEnd: `${seedYear + 1}-06-16`,
        powertrainEnd: `${seedYear + 3}-06-16`,
        nextServiceDate: seedShiftDays(seedAt, 45),
        financedModel: `${seedVehicle.name} ${seedVehicle.trim}`,
        contractDate: `${seedYear - 2}-06-16`,
      });

      const paymentInsert = db.prepare(`
        INSERT INTO vehicle_payments
          (payment_date, amount_cents, principal_cents, status, note)
        VALUES (?, ?, 0, ?, ?)
      `);
      for (let offset = -6; offset <= -1; offset += 1) {
        paymentInsert.run(seedDay(seedAt, offset, seedVehicle.paymentDay), seedVehicle.monthlyPaymentCents, "completed", "Regular payment completed");
      }
      paymentInsert.run(seedDay(seedAt, 0, seedVehicle.paymentDay), seedVehicle.monthlyPaymentCents, "scheduled", "Payment scheduled");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const billCount = db.prepare("SELECT COUNT(*) AS count FROM monthly_bills").get().count;
  if (billCount === 0) {
    const billInsert = db.prepare(`
      INSERT INTO monthly_bills (name, category, amount_cents, due_day, frequency, autopay, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const bill of seedBills) billInsert.run(...bill);
  }

  const statementCount = db.prepare("SELECT COUNT(*) AS count FROM monthly_statements").get().count;
  if (statementCount === 0) {
    const latestMonth = db.prepare(`
      SELECT substr(MAX(entry_date), 1, 7) AS month_key FROM income_entries
    `).get().month_key;
    const vehicle = toObject(db.prepare("SELECT * FROM vehicle_loan WHERE id = 1").get());
    if (latestMonth && vehicle) {
      const income = db.prepare(`
        SELECT COALESCE(SUM(amount_cents), 0) AS total
        FROM income_entries
        WHERE entry_date >= ? AND entry_date < ?
      `).get(`${latestMonth}-01`, nextMonthKey(latestMonth)).total;
      db.prepare(`
        INSERT INTO monthly_statements
          (month_key, previous_balance_cents, previous_balance_as_of, income_cents, vehicle_balance_cents, vehicle_balance_as_of, vehicle_payment_cents, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        latestMonth,
        0,
        `${latestMonth}-01`,
        income,
        vehicle.balance_cents,
        vehicle.balance_as_of,
        vehicle.monthly_payment_cents,
        "Initial statement generated from existing entries",
      );
    }
  }

  const api = {
    db,
    close() {
      db.close();
    },
    debts() {
      return db.prepare("SELECT * FROM debt_accounts ORDER BY balance_cents DESC, name ASC").all().map(toObject);
    },
    debtActivity(limit = 10) {
      return db.prepare(`
        SELECT a.*, d.name AS account_name
        FROM debt_activity a JOIN debt_accounts d ON d.id = a.account_id
        ORDER BY a.activity_date DESC, a.id DESC LIMIT ?
      `).all(limit).map(toObject);
    },
    debtActivityForMonth(monthKey) {
      return db.prepare(`
        SELECT a.*, d.name AS account_name
        FROM debt_activity a JOIN debt_accounts d ON d.id = a.account_id
        WHERE a.activity_date >= ? AND a.activity_date < ?
        ORDER BY a.activity_date DESC, a.id DESC
      `).all(`${monthKey}-01`, nextMonthKey(monthKey)).map(toObject);
    },
    debtPaymentsTotal() {
      return db.prepare(`
        SELECT COALESCE(SUM(amount_cents), 0) AS total
        FROM debt_activity
        WHERE activity_type = 'payment'
      `).get().total;
    },
    updateDebtBalances(entries, date) {
      const update = db.prepare("UPDATE debt_accounts SET balance_cents = ? WHERE id = ?");
      const log = db.prepare(`
        INSERT INTO debt_activity (account_id, activity_date, amount_cents, activity_type, note)
        VALUES (?, ?, ?, 'balance_update', 'Balance snapshot saved')
      `);
      db.exec("BEGIN");
      try {
        for (const entry of entries) {
          update.run(entry.balanceCents, entry.id);
          log.run(entry.id, date, entry.balanceCents);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    updateDebtBalance(id, balanceCents, date) {
      const account = toObject(db.prepare("SELECT * FROM debt_accounts WHERE id = ?").get(id));
      if (!account) return false;
      db.exec("BEGIN");
      try {
        db.prepare("UPDATE debt_accounts SET balance_cents = ? WHERE id = ?").run(balanceCents, id);
        db.prepare(`
          INSERT INTO debt_activity (account_id, activity_date, amount_cents, activity_type, note)
          VALUES (?, ?, ?, 'balance_update', 'Single-card balance snapshot saved')
        `).run(id, date, balanceCents);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return true;
    },
    makeDebtPayment({ accountId, amountCents, date, note }) {
      const account = toObject(db.prepare("SELECT * FROM debt_accounts WHERE id = ?").get(accountId));
      if (!account) return false;
      const applied = Math.min(amountCents, account.balance_cents);
      db.exec("BEGIN");
      try {
        db.prepare("UPDATE debt_accounts SET balance_cents = balance_cents - ? WHERE id = ?").run(applied, accountId);
        db.prepare(`
          INSERT INTO debt_activity (account_id, activity_date, amount_cents, activity_type, note)
          VALUES (?, ?, ?, 'payment', ?)
        `).run(accountId, date, applied, note);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return true;
    },
    deleteDebtPayment(id) {
      const activity = toObject(db.prepare(`
        SELECT * FROM debt_activity WHERE id = ? AND activity_type = 'payment'
      `).get(id));
      if (!activity) return false;
      db.exec("BEGIN");
      try {
        db.prepare("UPDATE debt_accounts SET balance_cents = balance_cents + ? WHERE id = ?").run(
          activity.amount_cents,
          activity.account_id,
        );
        db.prepare("DELETE FROM debt_activity WHERE id = ?").run(id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return true;
    },
    addDebt({ slug, name, balanceCents, color, creditLimitCents = 0, apr = 0, minimumPaymentCents = 0, paymentDueDay = 1, statementCloseDay = 1, autopay = 0, note = "" }) {
      db.prepare(`
        INSERT INTO debt_accounts
          (slug, name, balance_cents, color, credit_limit_cents, apr, minimum_payment_cents, payment_due_day, statement_close_day, autopay, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(slug, name, balanceCents, color, creditLimitCents, apr, minimumPaymentCents, paymentDueDay, statementCloseDay, autopay, note);
    },
    updateDebtProfile(id, { name, creditLimitCents, apr, minimumPaymentCents, paymentDueDay, statementCloseDay, autopay, note }) {
      return db.prepare(`
        UPDATE debt_accounts
        SET name = ?, credit_limit_cents = ?, apr = ?, minimum_payment_cents = ?, payment_due_day = ?, statement_close_day = ?, autopay = ?, note = ?
        WHERE id = ?
      `).run(name, creditLimitCents, apr, minimumPaymentCents, paymentDueDay, statementCloseDay, autopay, note, id).changes > 0;
    },
    deleteDebt(id) {
      if (db.prepare("SELECT COUNT(*) AS count FROM debt_accounts").get().count <= 1) return false;
      if (!db.prepare("SELECT id FROM debt_accounts WHERE id = ?").get(id)) return false;
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM debt_activity WHERE account_id = ?").run(id);
        db.prepare("DELETE FROM debt_accounts WHERE id = ?").run(id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return true;
    },
    income() {
      return db.prepare("SELECT * FROM income_entries ORDER BY entry_date DESC, id DESC").all().map(toObject);
    },
    // Inclusive date ranges, for pay-cycle tracking on Cashflow.
    incomeBetween(start, end) {
      return db.prepare(`
        SELECT * FROM income_entries WHERE entry_date >= ? AND entry_date <= ? ORDER BY entry_date DESC, id DESC
      `).all(start, end).map(toObject);
    },
    spendingBetween(start, end) {
      return db.prepare(`
        SELECT * FROM spending_entries WHERE entry_date >= ? AND entry_date <= ? ORDER BY entry_date DESC, id DESC
      `).all(start, end).map(toObject);
    },
    debtActivityBetween(start, end) {
      return db.prepare(`
        SELECT a.*, d.name AS account_name
        FROM debt_activity a JOIN debt_accounts d ON d.id = a.account_id
        WHERE a.activity_date >= ? AND a.activity_date <= ?
        ORDER BY a.activity_date DESC, a.id DESC
      `).all(start, end).map(toObject);
    },
    incomeForMonth(monthKey) {
      return db.prepare(`
        SELECT * FROM income_entries
        WHERE entry_date >= ? AND entry_date < ?
        ORDER BY entry_date DESC, id DESC
      `).all(`${monthKey}-01`, nextMonthKey(monthKey)).map(toObject);
    },
    spending() {
      return db.prepare("SELECT * FROM spending_entries ORDER BY entry_date DESC, id DESC").all().map(toObject);
    },
    spendingForMonth(monthKey) {
      return db.prepare(`
        SELECT * FROM spending_entries
        WHERE entry_date >= ? AND entry_date < ?
        ORDER BY entry_date DESC, id DESC
      `).all(`${monthKey}-01`, nextMonthKey(monthKey)).map(toObject);
    },
    addIncome(entry) {
      db.prepare(
        "INSERT INTO income_entries (source, amount_cents, entry_date, note) VALUES (?, ?, ?, ?)",
      ).run(entry.label, entry.amountCents, entry.date, entry.note);
    },
    updateIncome(id, entry) {
      return db.prepare(`
        UPDATE income_entries SET source = ?, amount_cents = ?, entry_date = ?, note = ? WHERE id = ?
      `).run(entry.label, entry.amountCents, entry.date, entry.note, id).changes > 0;
    },
    deleteIncome(id) {
      return db.prepare("DELETE FROM income_entries WHERE id = ?").run(id).changes > 0;
    },
    addSpending(entry) {
      db.prepare(
        "INSERT INTO spending_entries (category, amount_cents, entry_date, note) VALUES (?, ?, ?, ?)",
      ).run(entry.label, entry.amountCents, entry.date, entry.note);
    },
    updateSpending(id, entry) {
      return db.prepare(`
        UPDATE spending_entries SET category = ?, amount_cents = ?, entry_date = ?, note = ? WHERE id = ?
      `).run(entry.label, entry.amountCents, entry.date, entry.note, id).changes > 0;
    },
    deleteSpending(id) {
      return db.prepare("DELETE FROM spending_entries WHERE id = ?").run(id).changes > 0;
    },
    // Removes every expense dated within an inclusive range; returns how many went.
    clearSpendingBetween(start, end) {
      return Number(db.prepare("DELETE FROM spending_entries WHERE entry_date >= ? AND entry_date <= ?").run(start, end).changes);
    },
    createSpendingImport(fileName, payload) {
      db.prepare("DELETE FROM spending_imports WHERE status = 'pending' AND created_at < datetime('now', '-1 day')").run();
      const result = db.prepare("INSERT INTO spending_imports (file_name, payload) VALUES (?, ?)").run(fileName, JSON.stringify(payload));
      return Number(result.lastInsertRowid);
    },
    spendingImport(id) {
      const row = toObject(db.prepare("SELECT * FROM spending_imports WHERE id = ?").get(id));
      if (!row) return null;
      let payload = {};
      try {
        payload = JSON.parse(row.payload);
      } catch {
        payload = {};
      }
      return { ...row, payload };
    },
    commitSpendingImport(id, rows) {
      const record = db.prepare("SELECT status FROM spending_imports WHERE id = ?").get(id);
      if (!record || record.status !== "pending") return false;
      const insert = db.prepare(
        "INSERT INTO spending_entries (category, amount_cents, entry_date, note, import_id) VALUES (?, ?, ?, ?, ?)",
      );
      const dates = rows.map((row) => row.date).sort();
      db.exec("BEGIN");
      try {
        for (const row of rows) insert.run(row.category, row.amountCents, row.date, row.description, id);
        db.prepare(`
          UPDATE spending_imports
          SET status = 'imported', payload = '{}', entry_count = ?, total_cents = ?, first_date = ?, last_date = ?, imported_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(rows.length, rows.reduce((sum, row) => sum + row.amountCents, 0), dates[0] || "", dates.at(-1) || "", id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return true;
    },
    updateSpendingImportPayload(id, payload) {
      return db.prepare("UPDATE spending_imports SET payload = ? WHERE id = ? AND status = 'pending'").run(JSON.stringify(payload), id).changes > 0;
    },
    discardSpendingImport(id) {
      return db.prepare("DELETE FROM spending_imports WHERE id = ? AND status = 'pending'").run(id).changes > 0;
    },
    undoSpendingImport(id) {
      const record = db.prepare("SELECT status FROM spending_imports WHERE id = ?").get(id);
      if (!record || record.status !== "imported") return null;
      db.exec("BEGIN");
      try {
        const removed = db.prepare("DELETE FROM spending_entries WHERE import_id = ?").run(id).changes;
        db.prepare("UPDATE spending_imports SET status = 'undone' WHERE id = ?").run(id);
        db.exec("COMMIT");
        return Number(removed);
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    recentSpendingImports(limit = 5) {
      return db.prepare(`
        SELECT id, file_name, entry_count, total_cents, first_date, last_date, imported_at,
          (SELECT COUNT(*) FROM spending_entries WHERE import_id = spending_imports.id) AS remaining
        FROM spending_imports
        WHERE status = 'imported' AND EXISTS (SELECT 1 FROM spending_entries WHERE import_id = spending_imports.id)
        ORDER BY id DESC
        LIMIT ?
      `).all(limit).map(toObject);
    },
    bills() {
      return db.prepare("SELECT * FROM monthly_bills ORDER BY due_day ASC, name ASC").all().map(toObject);
    },
    addBill(entry) {
      const result = db.prepare(`
        INSERT INTO monthly_bills (name, category, amount_cents, due_day, frequency, autopay, note)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(entry.name, entry.category, entry.amountCents, entry.dueDay, entry.frequency, entry.autopay, entry.note);
      return Number(result.lastInsertRowid);
    },
    updateBill(id, entry) {
      return db.prepare(`
        UPDATE monthly_bills
        SET name = ?, category = ?, amount_cents = ?, due_day = ?, frequency = ?, autopay = ?, note = ?
        WHERE id = ?
      `).run(entry.name, entry.category, entry.amountCents, entry.dueDay, entry.frequency, entry.autopay, entry.note, id).changes > 0;
    },
    deleteBill(id) {
      db.prepare("DELETE FROM bill_month_status WHERE bill_id = ?").run(id);
      db.prepare("DELETE FROM bill_amount_history WHERE bill_id = ?").run(id);
      return db.prepare("DELETE FROM monthly_bills WHERE id = ?").run(id).changes > 0;
    },
    billAmountHistory() {
      return db.prepare(`
        SELECT h.*, b.name AS bill_name
        FROM bill_amount_history h
        JOIN monthly_bills b ON b.id = h.bill_id
        ORDER BY h.month_key ASC, b.due_day ASC, b.name ASC
      `).all().map(toObject);
    },
    recordBillAmount({ billId, monthKey, amountCents }) {
      const bill = db.prepare("SELECT id FROM monthly_bills WHERE id = ?").get(billId);
      if (!bill || !monthKey || amountCents === null || amountCents < 0) return false;
      db.prepare(`
        INSERT INTO bill_amount_history (bill_id, month_key, amount_cents)
        VALUES (?, ?, ?)
        ON CONFLICT(bill_id, month_key) DO UPDATE SET
          amount_cents = excluded.amount_cents,
          updated_at = CURRENT_TIMESTAMP
      `).run(billId, monthKey, amountCents);
      return true;
    },
    recordBillAmountsForMonth(monthKey) {
      const snapshot = db.prepare(`
        INSERT INTO bill_amount_history (bill_id, month_key, amount_cents)
        VALUES (?, ?, ?)
        ON CONFLICT(bill_id, month_key) DO UPDATE SET
          amount_cents = excluded.amount_cents,
          updated_at = CURRENT_TIMESTAMP
      `);
      const bills = db.prepare("SELECT id, amount_cents FROM monthly_bills").all();
      for (const bill of bills) snapshot.run(bill.id, monthKey, bill.amount_cents);
    },
    billStatusesForMonth(monthKey) {
      return db.prepare("SELECT * FROM bill_month_status WHERE month_key = ?").all(monthKey).map(toObject);
    },
    saveBillStatus({ billId, monthKey, dueDate, status, paidAt = "", ignoredUntil = "", note = "" }) {
      const bill = db.prepare("SELECT id FROM monthly_bills WHERE id = ?").get(billId);
      if (!bill) return false;
      if (status === "unpaid") {
        return db.prepare("DELETE FROM bill_month_status WHERE bill_id = ? AND month_key = ?").run(billId, monthKey).changes > 0;
      }
      if (!["paid", "ignored"].includes(status)) return false;
      db.prepare(`
        INSERT INTO bill_month_status (bill_id, month_key, due_date, status, paid_at, ignored_until, note)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(bill_id, month_key) DO UPDATE SET
          due_date = excluded.due_date,
          status = excluded.status,
          paid_at = excluded.paid_at,
          ignored_until = excluded.ignored_until,
          note = excluded.note,
          updated_at = CURRENT_TIMESTAMP
      `).run(billId, monthKey, dueDate, status, paidAt, ignoredUntil, note);
      return true;
    },
    setting(key) {
      return toObject(db.prepare("SELECT * FROM workflow_settings WHERE key = ?").get(key))?.value || "";
    },
    settings() {
      return Object.fromEntries(db.prepare("SELECT key, value FROM workflow_settings").all().map((entry) => [entry.key, entry.value]));
    },
    saveSetting(key, value) {
      db.prepare(`
        INSERT INTO workflow_settings (key, value)
        VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `).run(key, value);
    },
    dismissedSmartAlertIds() {
      return db.prepare("SELECT alert_id FROM smart_alert_dismissals ORDER BY dismissed_at DESC").all().map((entry) => entry.alert_id);
    },
    dismissSmartAlert(alertId) {
      if (typeof alertId !== "string" || !/^[a-z0-9][a-z0-9._:-]{0,119}$/i.test(alertId)) return false;
      db.prepare(`
        INSERT INTO smart_alert_dismissals (alert_id)
        VALUES (?)
        ON CONFLICT(alert_id) DO UPDATE SET dismissed_at = CURRENT_TIMESTAMP
      `).run(alertId);
      return true;
    },
    dailyNews(tab, dateKey) {
      return db.prepare(`
        SELECT * FROM daily_news_items
        WHERE tab = ? AND date_key = ?
        ORDER BY rank ASC, score DESC
      `).all(tab, dateKey).map(toObject);
    },
    replaceDailyNews(tab, dateKey, items) {
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM daily_news_items WHERE tab = ? AND date_key = ?").run(tab, dateKey);
        const insert = db.prepare(`
          INSERT INTO daily_news_items
            (tab, date_key, rank, title, summary, url, source, published_at, importance, score)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        items.slice(0, 50).forEach((item, index) => {
          insert.run(
            tab,
            dateKey,
            index + 1,
            item.title,
            item.summary || "",
            item.url,
            item.source || "News",
            item.publishedAt || "",
            item.importance || "Watch",
            item.score || 0,
          );
        });
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    vehicle() {
      return toObject(db.prepare("SELECT * FROM vehicle_loan WHERE id = 1").get());
    },
    vehicleProfile() {
      const profile = toObject(db.prepare("SELECT * FROM vehicle_profile WHERE id = 1").get());
      if (profile) return profile;
      db.prepare(`
        INSERT INTO vehicle_profile (id, covered_until_note, contract_plain_english)
        VALUES (1, 'Add exact figures from your contract documents.', 'Add prepayment, late-fee, insurance, GAP, warranty exclusion, and cancellation notes in plain English.')
      `).run();
      return toObject(db.prepare("SELECT * FROM vehicle_profile WHERE id = 1").get());
    },
    updateVehicleProfile(entry) {
      const profileEntry = {
        currentMileage: entry.currentMileage,
        mileageAsOf: entry.mileageAsOf,
        warrantyMiles: entry.warrantyMiles,
        warrantyEndDate: entry.warrantyEndDate,
        powertrainMiles: entry.powertrainMiles,
        powertrainEndDate: entry.powertrainEndDate,
        nextServiceDate: entry.nextServiceDate,
        nextServiceMileage: entry.nextServiceMileage,
        nextServiceCostCents: entry.nextServiceCostCents,
        financedModel: entry.financedModel,
        amountBorrowedCents: entry.amountBorrowedCents,
        loanTermMonths: entry.loanTermMonths,
        scheduledInterestCents: entry.scheduledInterestCents,
        serviceContractCents: entry.serviceContractCents,
        gapInsuranceCents: entry.gapInsuranceCents,
        glasscoatCents: entry.glasscoatCents,
        keyReplacementCents: entry.keyReplacementCents,
        vin: entry.vin,
        serviceContractProvider: entry.serviceContractProvider,
        serviceContractObligor: entry.serviceContractObligor,
        serviceContractPlan: entry.serviceContractPlan,
        serviceContractDeductibleCents: entry.serviceContractDeductibleCents,
        serviceContractContractDate: entry.serviceContractContractDate,
        serviceContractPlainEnglish: entry.serviceContractPlainEnglish,
        gapProvider: entry.gapProvider,
        gapPlainEnglish: entry.gapPlainEnglish,
        keyProvider: entry.keyProvider,
        keyContractDate: entry.keyContractDate,
        keyPlan: entry.keyPlan,
        keyVehicleType: entry.keyVehicleType,
        keyRoadsidePhone: entry.keyRoadsidePhone,
        keyAdminPhone: entry.keyAdminPhone,
        keyPlainEnglish: entry.keyPlainEnglish,
        glasscoatProvider: entry.glasscoatProvider,
        glasscoatAppliedDate: entry.glasscoatAppliedDate,
        glasscoatApplicationMileage: entry.glasscoatApplicationMileage,
        glasscoatWarrantyNumber: entry.glasscoatWarrantyNumber,
        glasscoatPlainEnglish: entry.glasscoatPlainEnglish,
        basicWarrantyYears: entry.basicWarrantyYears,
        powertrainWarrantyYears: entry.powertrainWarrantyYears,
        serviceContractYears: entry.serviceContractYears,
        serviceContractMiles: entry.serviceContractMiles,
        coveredUntilNote: entry.coveredUntilNote,
        contractPlainEnglish: entry.contractPlainEnglish,
      };
      db.prepare(`
        INSERT INTO vehicle_profile
          (id, current_mileage, mileage_as_of, warranty_miles, warranty_end_date, powertrain_miles, powertrain_end_date, next_service_date, next_service_mileage, next_service_cost_cents, financed_model, amount_borrowed_cents, loan_term_months, scheduled_interest_cents, service_contract_cents, gap_insurance_cents, glasscoat_cents, key_replacement_cents, vin, service_contract_provider, service_contract_obligor, service_contract_plan, service_contract_deductible_cents, service_contract_contract_date, service_contract_plain_english, gap_provider, gap_plain_english, key_provider, key_contract_date, key_plan, key_vehicle_type, key_roadside_phone, key_admin_phone, key_plain_english, glasscoat_provider, glasscoat_applied_date, glasscoat_application_mileage, glasscoat_warranty_number, glasscoat_plain_english, basic_warranty_years, powertrain_warranty_years, service_contract_years, service_contract_miles, covered_until_note, contract_plain_english)
        VALUES (1, @currentMileage, @mileageAsOf, @warrantyMiles, @warrantyEndDate, @powertrainMiles, @powertrainEndDate, @nextServiceDate, @nextServiceMileage, @nextServiceCostCents, @financedModel, @amountBorrowedCents, @loanTermMonths, @scheduledInterestCents, @serviceContractCents, @gapInsuranceCents, @glasscoatCents, @keyReplacementCents, @vin, @serviceContractProvider, @serviceContractObligor, @serviceContractPlan, @serviceContractDeductibleCents, @serviceContractContractDate, @serviceContractPlainEnglish, @gapProvider, @gapPlainEnglish, @keyProvider, @keyContractDate, @keyPlan, @keyVehicleType, @keyRoadsidePhone, @keyAdminPhone, @keyPlainEnglish, @glasscoatProvider, @glasscoatAppliedDate, @glasscoatApplicationMileage, @glasscoatWarrantyNumber, @glasscoatPlainEnglish, @basicWarrantyYears, @powertrainWarrantyYears, @serviceContractYears, @serviceContractMiles, @coveredUntilNote, @contractPlainEnglish)
        ON CONFLICT(id) DO UPDATE SET
          current_mileage = excluded.current_mileage,
          mileage_as_of = excluded.mileage_as_of,
          warranty_miles = excluded.warranty_miles,
          warranty_end_date = excluded.warranty_end_date,
          powertrain_miles = excluded.powertrain_miles,
          powertrain_end_date = excluded.powertrain_end_date,
          next_service_date = excluded.next_service_date,
          next_service_mileage = excluded.next_service_mileage,
          next_service_cost_cents = excluded.next_service_cost_cents,
          financed_model = excluded.financed_model,
          amount_borrowed_cents = excluded.amount_borrowed_cents,
          loan_term_months = excluded.loan_term_months,
          scheduled_interest_cents = excluded.scheduled_interest_cents,
          service_contract_cents = excluded.service_contract_cents,
          gap_insurance_cents = excluded.gap_insurance_cents,
          glasscoat_cents = excluded.glasscoat_cents,
          key_replacement_cents = excluded.key_replacement_cents,
          vin = excluded.vin,
          service_contract_provider = excluded.service_contract_provider,
          service_contract_obligor = excluded.service_contract_obligor,
          service_contract_plan = excluded.service_contract_plan,
          service_contract_deductible_cents = excluded.service_contract_deductible_cents,
          service_contract_contract_date = excluded.service_contract_contract_date,
          service_contract_plain_english = excluded.service_contract_plain_english,
          gap_provider = excluded.gap_provider,
          gap_plain_english = excluded.gap_plain_english,
          key_provider = excluded.key_provider,
          key_contract_date = excluded.key_contract_date,
          key_plan = excluded.key_plan,
          key_vehicle_type = excluded.key_vehicle_type,
          key_roadside_phone = excluded.key_roadside_phone,
          key_admin_phone = excluded.key_admin_phone,
          key_plain_english = excluded.key_plain_english,
          glasscoat_provider = excluded.glasscoat_provider,
          glasscoat_applied_date = excluded.glasscoat_applied_date,
          glasscoat_application_mileage = excluded.glasscoat_application_mileage,
          glasscoat_warranty_number = excluded.glasscoat_warranty_number,
          glasscoat_plain_english = excluded.glasscoat_plain_english,
          basic_warranty_years = excluded.basic_warranty_years,
          powertrain_warranty_years = excluded.powertrain_warranty_years,
          service_contract_years = excluded.service_contract_years,
          service_contract_miles = excluded.service_contract_miles,
          covered_until_note = excluded.covered_until_note,
          contract_plain_english = excluded.contract_plain_english,
          updated_at = CURRENT_TIMESTAMP
      `).run(profileEntry);
    },
    updateVehicleMileage({ currentMileage, mileageAsOf }) {
      db.prepare(`
        INSERT INTO vehicle_profile (id, current_mileage, mileage_as_of)
        VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          current_mileage = excluded.current_mileage,
          mileage_as_of = excluded.mileage_as_of,
          updated_at = CURRENT_TIMESTAMP
      `).run(currentMileage, mileageAsOf);
    },
    updateVehicleLoanTerms({ apr, monthlyPaymentCents, maturityDate }) {
      db.prepare(`
        UPDATE vehicle_loan
        SET apr = ?, monthly_payment_cents = ?, maturity_date = ?
        WHERE id = 1
      `).run(apr, monthlyPaymentCents, maturityDate);
    },
    vehiclePayments() {
      return db.prepare("SELECT * FROM vehicle_payments ORDER BY payment_date DESC, id DESC").all().map(toObject);
    },
    vehiclePaymentsForMonth(monthKey) {
      return db.prepare(`
        SELECT * FROM vehicle_payments
        WHERE payment_date >= ? AND payment_date < ?
        ORDER BY payment_date DESC, id DESC
      `).all(`${monthKey}-01`, nextMonthKey(monthKey)).map(toObject);
    },
    monthlyStatement(monthKey) {
      return toObject(db.prepare("SELECT * FROM monthly_statements WHERE month_key = ?").get(monthKey));
    },
    monthlyStatements() {
      return db.prepare("SELECT * FROM monthly_statements ORDER BY month_key DESC").all().map(toObject);
    },
    saveMonthlyStatement({ monthKey, previousBalanceCents = 0, previousBalanceAsOf, incomeCents, vehicleBalanceCents, vehicleBalanceAsOf, vehiclePaymentCents, note }) {
      db.exec("BEGIN");
      try {
        db.prepare(`
          INSERT INTO monthly_statements
            (month_key, previous_balance_cents, previous_balance_as_of, income_cents, vehicle_balance_cents, vehicle_balance_as_of, vehicle_payment_cents, note)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(month_key) DO UPDATE SET
            previous_balance_cents = excluded.previous_balance_cents,
            previous_balance_as_of = excluded.previous_balance_as_of,
            income_cents = excluded.income_cents,
            vehicle_balance_cents = excluded.vehicle_balance_cents,
            vehicle_balance_as_of = excluded.vehicle_balance_as_of,
            vehicle_payment_cents = excluded.vehicle_payment_cents,
            note = excluded.note,
            updated_at = CURRENT_TIMESTAMP
        `).run(monthKey, previousBalanceCents, previousBalanceAsOf || `${monthKey}-01`, incomeCents, vehicleBalanceCents, vehicleBalanceAsOf, vehiclePaymentCents, note);
        db.prepare(`
          UPDATE vehicle_loan
          SET balance_cents = ?, balance_as_of = ?, monthly_payment_cents = ?
          WHERE id = 1
        `).run(vehicleBalanceCents, vehicleBalanceAsOf, vehiclePaymentCents);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    updateVehicleBalance(balanceCents, date) {
      db.prepare("UPDATE vehicle_loan SET balance_cents = ?, balance_as_of = ? WHERE id = 1").run(balanceCents, date);
    },
    addVehiclePayment({ date, amountCents, principalCents, status, note }) {
      db.exec("BEGIN");
      try {
        db.prepare(`
          INSERT INTO vehicle_payments (payment_date, amount_cents, principal_cents, status, note)
          VALUES (?, ?, ?, ?, ?)
        `).run(date, amountCents, principalCents, status, note);
        if (status === "completed" && principalCents > 0) {
          db.prepare(`
            UPDATE vehicle_loan
            SET balance_cents = MAX(0, balance_cents - ?), balance_as_of = ?
            WHERE id = 1
          `).run(principalCents, date);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    updateVehiclePayment(id, { date, amountCents, principalCents, status, note }) {
      const existing = toObject(db.prepare("SELECT * FROM vehicle_payments WHERE id = ?").get(id));
      if (!existing) return false;
      const previousPrincipal = existing.status === "completed" ? existing.principal_cents : 0;
      const nextPrincipal = status === "completed" ? principalCents : 0;
      db.exec("BEGIN");
      try {
        db.prepare(`
          UPDATE vehicle_payments
          SET payment_date = ?, amount_cents = ?, principal_cents = ?, status = ?, note = ?
          WHERE id = ?
        `).run(date, amountCents, principalCents, status, note, id);
        db.prepare(`
          UPDATE vehicle_loan
          SET balance_cents = MAX(0, balance_cents + ? - ?), balance_as_of = ?
          WHERE id = 1
        `).run(previousPrincipal, nextPrincipal, date);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return true;
    },
    deleteVehiclePayment(id) {
      const existing = toObject(db.prepare("SELECT * FROM vehicle_payments WHERE id = ?").get(id));
      if (!existing) return false;
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM vehicle_payments WHERE id = ?").run(id);
        if (existing.status === "completed" && existing.principal_cents > 0) {
          db.prepare("UPDATE vehicle_loan SET balance_cents = balance_cents + ? WHERE id = 1").run(existing.principal_cents);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return true;
    },
  };
  return api;
}
