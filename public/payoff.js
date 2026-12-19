// Debt payoff projection shared by the browser charts and the server.
// All money is in integer cents. One step is one month: interest accrues, every open
// debt gets its minimum, then the extra payment plus any freed-up minimums (the
// rollover) goes to the strategy's current target.

const MAX_MONTHS = 600;

function orderFor(strategy, debts) {
  const open = debts.filter((debt) => debt.balance > 0);
  if (strategy === "snowball") {
    return open.sort((left, right) => left.balance - right.balance || right.apr - left.apr || left.index - right.index);
  }
  return open.sort((left, right) => right.apr - left.apr || left.balance - right.balance || left.index - right.index);
}

/**
 * @param {Array<{name: string, balance_cents: number, apr: number, minimum_payment_cents: number}>} accounts
 * @param {{strategy?: "avalanche"|"snowball"|"minimums", extraCents?: number}} options
 */
export function projectPayoff(accounts, { strategy = "avalanche", extraCents = 0 } = {}) {
  const debts = accounts.map((account, index) => ({
    index,
    name: account.name,
    apr: Number(account.apr) || 0,
    balance: Math.max(Math.round(account.balance_cents) || 0, 0),
    minimum: Math.max(Math.round(account.minimum_payment_cents) || 0, 0),
    interestCents: 0,
    payoffMonth: null,
  }));
  const rollover = strategy !== "minimums";
  const extra = rollover ? Math.max(Math.round(extraCents) || 0, 0) : 0;
  const startTotal = debts.reduce((sum, debt) => sum + debt.balance, 0);
  const months = [{ month: 0, totalCents: startTotal, balances: debts.map((debt) => debt.balance) }];
  for (const debt of debts) if (debt.balance === 0) debt.payoffMonth = 0;
  const budget = debts.reduce((sum, debt) => sum + (debt.balance > 0 ? debt.minimum : 0), 0) + extra;
  let stalled = startTotal > 0 && budget === 0;

  for (let month = 1; month <= MAX_MONTHS && !stalled; month += 1) {
    const open = debts.filter((debt) => debt.balance > 0);
    if (!open.length) break;
    for (const debt of open) {
      const interest = Math.round(debt.balance * (debt.apr / 100 / 12));
      debt.balance += interest;
      debt.interestCents += interest;
    }
    let available = rollover ? budget : open.reduce((sum, debt) => sum + debt.minimum, 0);
    for (const debt of open) {
      const paid = Math.min(debt.minimum, debt.balance, available);
      debt.balance -= paid;
      available -= paid;
    }
    if (rollover) {
      for (const debt of orderFor(strategy, debts)) {
        if (available <= 0) break;
        const paid = Math.min(debt.balance, available);
        debt.balance -= paid;
        available -= paid;
      }
    }
    for (const debt of debts) if (debt.balance === 0 && debt.payoffMonth === null) debt.payoffMonth = month;
    const totalCents = debts.reduce((sum, debt) => sum + debt.balance, 0);
    months.push({ month, totalCents, balances: debts.map((debt) => debt.balance) });
    const previous = months.at(-2).totalCents;
    if (totalCents >= previous && totalCents > 0) stalled = true;
  }

  const finished = debts.every((debt) => debt.payoffMonth !== null);
  return {
    strategy,
    extraCents: extra,
    startTotalCents: startTotal,
    months,
    debtFreeMonth: finished ? Math.max(0, ...debts.map((debt) => debt.payoffMonth)) : null,
    totalInterestCents: debts.reduce((sum, debt) => sum + debt.interestCents, 0),
    stalled: !finished,
    debts: debts.map((debt) => ({ name: debt.name, apr: debt.apr, payoffMonth: debt.payoffMonth, interestCents: debt.interestCents })),
  };
}

/** Avalanche or snowball compared with paying only each minimum. */
export function comparePayoff(accounts, { strategy = "avalanche", extraCents = 0 } = {}) {
  const plan = projectPayoff(accounts, { strategy, extraCents });
  const baseline = projectPayoff(accounts, { strategy: "minimums" });
  const comparable = plan.debtFreeMonth !== null && baseline.debtFreeMonth !== null;
  return {
    plan,
    baseline,
    interestSavedCents: comparable ? Math.max(baseline.totalInterestCents - plan.totalInterestCents, 0) : null,
    monthsSooner: comparable ? Math.max(baseline.debtFreeMonth - plan.debtFreeMonth, 0) : null,
  };
}

/** "2026-12" plus n months, as "YYYY-MM". */
export function addMonths(monthKey, count) {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + count, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Month-by-month amortization of a single installment loan, such as a car loan. */
export function amortize({ balanceCents, apr, paymentCents }) {
  const rate = (Number(apr) || 0) / 100 / 12;
  let balance = Math.max(Math.round(balanceCents) || 0, 0);
  const rows = [{ month: 0, balanceCents: balance, interestCents: 0, principalCents: 0 }];
  for (let month = 1; month <= MAX_MONTHS && balance > 0; month += 1) {
    const interest = Math.round(balance * rate);
    const payment = Math.min(paymentCents, balance + interest);
    if (payment <= interest) break;
    balance = balance + interest - payment;
    rows.push({ month, balanceCents: balance, interestCents: interest, principalCents: payment - interest });
  }
  return rows;
}
