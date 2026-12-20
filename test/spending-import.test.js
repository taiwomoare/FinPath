import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateRawSync } from "node:zlib";
import {
  ImportError,
  categoryFor,
  matchExisting,
  parseAmount,
  parseCsv,
  parseDate,
  parseDateDetail,
  monthFromText,
  readSpendingFile,
  sampleCsv,
} from "../spending-import.js";

// Minimal .xlsx writer: a zip of the XML parts Excel itself would write.
export function buildXlsx(rows, { sharedStrings = true, date1904 = false } = {}) {
  const strings = [];
  const stringIndex = (value) => {
    let index = strings.indexOf(value);
    if (index < 0) index = strings.push(value) - 1;
    return index;
  };
  const columnName = (index) => String.fromCharCode(65 + index);
  const sheetRows = rows.map((cells, rowIndex) => {
    const cellXml = cells.map((value, columnIndex) => {
      const ref = `${columnName(columnIndex)}${rowIndex + 1}`;
      if (value === null || value === undefined || value === "") return "";
      if (typeof value === "number") return `<c r="${ref}" s="1"><v>${value}</v></c>`;
      const escaped = String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
      return sharedStrings
        ? `<c r="${ref}" t="s"><v>${stringIndex(value)}</v></c>`
        : `<c r="${ref}" t="inlineStr"><is><t>${escaped}</t></is></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${cellXml}</row>`;
  }).join("");
  const files = {
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets><sheet name="Spending" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
  };
  if (sharedStrings) {
    files["xl/sharedStrings.xml"] = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings
      .map((value) => `<si><t>${value.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</t></si>`).join("")}</sst>`;
  }
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = deflateRawSync(Buffer.from(content));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(content), 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(content), 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

const csv = (text) => Buffer.from(text);

describe("spreadsheet values", () => {
  it("reads common US date formats and Excel serial dates", () => {
    assert.equal(parseDate("12/05/2026"), "2026-12-05");
    assert.equal(parseDate("2026-12-05"), "2026-12-05");
    assert.equal(parseDate("2026-12-05T14:22:00"), "2026-12-05");
    assert.equal(parseDate("12/5/26"), "2026-12-05");
    assert.equal(parseDate("12-05-2026 10:31 AM"), "2026-12-05");
    assert.equal(parseDate("25/12/2026"), "2026-12-25", "a first number over 12 can only be the day");
    assert.equal(parseDate("Dec 5, 2026"), "2026-12-05");
    assert.equal(parseDate("Saturday, December 5, 2026"), "2026-12-05");
    assert.equal(parseDate("5-Dec-2026"), "2026-12-05");
    assert.equal(parseDate(46361), "2026-12-05");
    assert.equal(parseDate(44899, { date1904: true }), "2026-12-05");
    assert.equal(parseDate("13/45/2026"), null);
    assert.equal(parseDate("Total"), null);
    assert.equal(parseDate(""), null);
  });

  it("reads amounts with symbols, separators and every negative style", () => {
    assert.equal(parseAmount("84.12"), 8412);
    assert.equal(parseAmount("$1,204.50"), 120450);
    assert.equal(parseAmount("-45.00"), -4500);
    assert.equal(parseAmount("($45.00)"), -4500);
    assert.equal(parseAmount("-$45"), -4500);
    assert.equal(parseAmount("45.00-"), -4500);
    assert.equal(parseAmount("45.00 CR"), -4500);
    assert.equal(parseAmount("USD 9.99"), 999);
    assert.equal(parseAmount(12.345), 1235);
    assert.equal(parseAmount("twelve"), null);
    assert.equal(parseAmount(""), null);
  });

  it("parses quoted CSV fields, escaped quotes, CRLF, semicolons and tabs", () => {
    const rows = parseCsv('\uFEFFDate,Description,Amount\r\n12/01/2026,"Dinner, with ""friends""","1,204.50"\r\n');
    assert.deepEqual(rows[1].cells, ["12/01/2026", 'Dinner, with "friends"', "1,204.50"]);
    assert.deepEqual(parseCsv("Date;Description;Amount\n2026-12-01;Gas;40").at(1).cells, ["2026-12-01", "Gas", "40"]);
    assert.deepEqual(parseCsv("Date\tDescription\tAmount\n2026-12-01\tGas\t40").at(1).cells, ["2026-12-01", "Gas", "40"]);
    const multiline = parseCsv('Date,Description,Amount\n12/01/2026,"two\nlines",5\n12/02/2026,next,6');
    assert.equal(multiline[2].rowNumber, 4, "row numbers follow the file's lines");
  });

  it("suggests categories from the file, the user's own names, then common merchants", () => {
    assert.equal(categoryFor("KROGER #123", { knownCategories: [] }), "Groceries");
    assert.equal(categoryFor("KROGER #123", { knownCategories: ["groceries"] }), "groceries", "keeps the user's spelling");
    assert.equal(categoryFor("Uber Eats order"), "Dining");
    assert.equal(categoryFor("UBER *TRIP"), "Transportation");
    assert.equal(categoryFor("December rent", { knownCategories: ["Rent"] }), "Rent");
    assert.equal(categoryFor("Kids soccer camp", { knownCategories: ["Soccer camp"] }), "Soccer camp");
    assert.equal(categoryFor("Anything", { fileCategory: "Hobbies" }), "Hobbies");
    assert.equal(categoryFor("Misc thing"), "Uncategorized");
  });
});

describe("readSpendingFile", () => {
  it("reads the documented Date, Description, Amount layout", () => {
    const result = readSpendingFile(csv(sampleCsv("2026-12")), "spending.csv");
    assert.equal(result.rows.length, 5);
    assert.deepEqual(result.rows[0], { rowNumber: 2, date: "2026-12-01", description: "Kroger groceries", category: "Groceries", amountCents: 8412 });
    assert.equal(result.skipped.length, 0);
  });

  it("works without a header row when columns are in the documented order", () => {
    const result = readSpendingFile(csv("12/01/2026,Coffee,4.50\n12/02/2026,Lunch,12.00\n"), "nohead.csv");
    assert.equal(result.rows.length, 2);
    assert.equal(result.rows[0].rowNumber, 1);
  });

  it("finds columns by heading in any order and ignores extra columns", () => {
    const result = readSpendingFile(csv("Amount,Notes,Transaction Date,Merchant,Card\n12.00,office,12/02/2026,Staples,Visa\n"), "x.csv");
    assert.deepEqual(result.rows[0], { rowNumber: 2, date: "2026-12-02", description: "Staples", category: "Uncategorized", amountCents: 1200 });
  });

  it("reads a Chase-style export: negative purchases, positive payments, own categories", () => {
    const file = [
      "Transaction Date,Post Date,Description,Category,Type,Amount,Memo",
      "12/03/2026,12/04/2026,STARBUCKS STORE 1234,Food & Drink,Sale,-6.45,",
      "12/04/2026,12/05/2026,AUTOMATIC PAYMENT - THANK,,Payment,500.00,",
      "12/05/2026,12/06/2026,TARGET 00012345,Shopping,Sale,-52.10,",
      "12/06/2026,12/07/2026,TARGET 00012345,Shopping,Return,12.00,",
      "12/07/2026,12/08/2026,NETFLIX.COM,Entertainment,Sale,-15.49,",
    ].join("\n");
    const result = readSpendingFile(csv(file), "chase.csv");
    assert.equal(result.spendingSign, -1);
    assert.deepEqual(result.rows.map((row) => [row.description, row.category, row.amountCents]), [
      ["STARBUCKS STORE 1234", "Food & Drink", 645],
      ["TARGET 00012345", "Shopping", 5210],
      ["NETFLIX.COM", "Entertainment", 1549],
    ]);
    assert.deepEqual(result.skipped.map((row) => row.rowNumber), [3, 5]);
    assert.match(result.skipped[0].reason, /refund, payment or deposit/);
  });

  it("reads a Capital One-style export with separate Debit and Credit columns", () => {
    const file = "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n2026-12-01,2026-12-02,1234,SHELL OIL,Gas/Automotive,41.30,\n2026-12-03,2026-12-04,1234,PAYMENT,Payment/Credit,,200.00\n";
    const result = readSpendingFile(csv(file), "capone.csv");
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].amountCents, 4130);
    assert.equal(result.skipped[0].reason, "No amount");
  });

  it("explains every row it leaves out, with the spreadsheet row number", () => {
    const file = "Date,Description,Amount\n12/01/2026,Coffee,4.50\nsoon,Mystery,3.00\n12/03/2026,Free sample,0\n12/04/2026,Book,ten\n,Total,7.50\n12/05/2026,Refund,-4.50\n";
    const result = readSpendingFile(csv(file), "messy.csv");
    assert.equal(result.rows.length, 1);
    assert.deepEqual(result.skipped.map((row) => [row.rowNumber, row.reason]), [
      [3, 'Date "soon" isn\'t a date FinPath recognizes'],
      [4, "Amount is zero"],
      [5, 'Amount "ten" isn\'t a number'],
      [6, "No date"],
      [7, "Negative amount: a refund or credit"],
    ]);
  });

  it("reads .xlsx workbooks with shared strings, inline strings and real Excel dates", () => {
    const rows = [["Date", "Description", "Amount"], [46357, "Kroger & co", 84.12], ["12/02/2026", "Shell", 41.3], [], [46359, "Netflix", 15.49]];
    for (const sharedStrings of [true, false]) {
      const result = readSpendingFile(buildXlsx(rows, { sharedStrings }), "book.xlsx");
      assert.deepEqual(result.rows.map((row) => [row.rowNumber, row.date, row.description, row.amountCents]), [
        [2, "2026-12-01", "Kroger & co", 8412],
        [3, "2026-12-02", "Shell", 4130],
        [5, "2026-12-03", "Netflix", 1549],
      ]);
    }
  });

  it("honors the 1904 date system some Mac workbooks use", () => {
    const result = readSpendingFile(buildXlsx([["Date", "Description", "Amount"], [44895, "Coffee", 4]], { date1904: true }), "mac.xlsx");
    assert.equal(result.rows[0].date, "2026-12-01");
  });

  it("refuses files it can't use, with a reason code", () => {
    const code = (buffer, name) => {
      try {
        readSpendingFile(buffer, name);
        return "ok";
      } catch (error) {
        assert.ok(error instanceof ImportError);
        return error.code;
      }
    };
    assert.equal(code(Buffer.alloc(0), "a.csv"), "empty");
    assert.equal(code(csv("x"), "old.xls"), "type");
    assert.equal(code(csv("Name,Color\nA,blue\n"), "a.csv"), "columns");
    assert.equal(code(csv("Date,Description,Amount\n"), "a.csv"), "empty");
    assert.equal(code(Buffer.from("PK\u0003\u0004 broken"), "a.xlsx"), "unreadable");
    assert.equal(code(Buffer.alloc(2 * 1024 * 1024 + 1, 65), "big.csv"), "size");
    assert.equal(code(csv(`Date,Description,Amount\n${"12/01/2026,x,1\n".repeat(2001)}`), "a.csv"), "rows");
  });
});

describe("budget-style dates without a year", () => {
  const november = { fallbackMonth: "2026-11" };
  it("fills in the missing month and year, and moves days past the month's end", () => {
    assert.deepEqual(parseDateDetail("1st Nov", november), { date: "2026-11-01", inferred: true, clamped: false });
    assert.equal(parseDate("27th", november), "2026-11-27");
    assert.equal(parseDate("Nov 1st", november), "2026-11-01");
    assert.equal(parseDate("11/1", november), "2026-11-01");
    assert.equal(parseDate(27, november), "2026-11-27", "a whole number cell is a day, not a 1900 date");
    assert.deepEqual(parseDateDetail("31st", november), { date: "2026-11-30", inferred: true, clamped: true });
    assert.equal(parseDate("Dec 30", { fallbackMonth: "2027-01" }), "2026-12-30", "the nearest year wins");
    assert.equal(parseDate("Jan 3", { fallbackMonth: "2026-12" }), "2027-01-03");
    assert.equal(parseDate("27th"), null, "no month to borrow from");
    assert.equal(parseDate("33rd", november), null);
    assert.deepEqual(parseDateDetail("1st Nov 2026", november), { date: "2026-11-01" }, "full dates are not marked");
  });

  it("finds the month in a file name", () => {
    assert.equal(monthFromText("Nov 2026 Budget Tracker.xlsx"), "2026-11");
    assert.equal(monthFromText("budget_november_2026.csv"), "2026-11");
    assert.equal(monthFromText("spending 2026-03.csv"), "2026-03");
    assert.equal(monthFromText("mayhem 2026.csv"), null);
    assert.equal(monthFromText("chase.csv"), null);
  });

  it("reads a monthly budget tracker laid out as Item/Category, Amount, Due Date", () => {
    const rows = [
      ["Item/Category", "Amount", "Due Date"],
      ["House", 1197.49, "1st Nov"],
      ["Light + Internet", 109.27, "27th Nov"],
      ["Insurance", 128.55, "30th"],
      ["Barclays", 100, "31st"],
      ["Klarna", 187.66, 24],
    ];
    const fromName = readSpendingFile(buildXlsx(rows), "Nov 2026 Budget Tracker.xlsx");
    assert.equal(fromName.assumedMonth, "2026-11");
    assert.equal(fromName.inferredCount, 5);
    assert.equal(fromName.clampedCount, 1);
    assert.deepEqual(fromName.rows.map((row) => [row.date, row.description, row.category, row.amountCents]), [
      ["2026-11-01", "House", "House", 119749],
      ["2026-11-27", "Light + Internet", "Light + Internet", 10927],
      ["2026-11-30", "Insurance", "Insurance", 12855],
      ["2026-11-30", "Barclays", "Barclays", 10000],
      ["2026-11-24", "Klarna", "Klarna", 18766],
    ]);
    const picked = readSpendingFile(buildXlsx(rows), "Budget.xlsx", { fallbackMonth: "2027-02" });
    assert.deepEqual(picked.rows.map((row) => row.date), ["2026-11-01", "2026-11-27", "2027-02-28", "2027-02-28", "2027-02-24"]);
  });
});

describe("matchExisting", () => {
  const saved = [
    { entry_date: "2026-12-01", amount_cents: 8412, category: "Groceries", note: "Kroger groceries" },
    { entry_date: "2026-12-02", amount_cents: 4130, category: "Gas", note: "" },
  ];
  it("skips exact repeats, flags same date and amount as possible, and counts each saved entry once", () => {
    const rows = [
      { date: "2026-12-01", description: "Kroger groceries", amountCents: 8412 },
      { date: "2026-12-01", description: "Kroger groceries", amountCents: 8412 },
      { date: "2026-12-02", description: "SHELL OIL 123", amountCents: 4130 },
      { date: "2026-12-03", description: "New", amountCents: 100 },
    ];
    const result = matchExisting(rows, saved);
    assert.equal(result.exact.length, 1);
    assert.equal(result.possible.length, 1);
    assert.equal(result.possible[0].matched, "Gas");
    assert.deepEqual(result.fresh.map((row) => row.description), ["Kroger groceries", "New"]);
  });
});
