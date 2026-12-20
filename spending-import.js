// Reads a spending spreadsheet (.csv or .xlsx) into rows of date, description and amount.
// Everything here is pure: no database, no network. The server decides what to store.
import { inflateRawSync } from "node:zlib";

export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 2000;
export const UNCATEGORIZED = "Uncategorized";

const MAX_INFLATED_BYTES = 40 * 1024 * 1024;
const MAX_AMOUNT_CENTS = 10_000_000_000;

export class ImportError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/* ---------- CSV ---------- */

function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || "";
  const outsideQuotes = firstLine.replace(/"[^"]*"/g, "");
  const counts = [",", ";", "\t"].map((delimiter) => [delimiter, outsideQuotes.split(delimiter).length - 1]);
  counts.sort((left, right) => right[1] - left[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

export function parseCsv(input) {
  const text = String(input).replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const endRow = () => {
    row.push(field);
    rows.push({ rowNumber: rowLine, cells: row });
    row = [];
    field = "";
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        if (character === "\n") line += 1;
        field += character;
      }
    } else if (character === '"' && field.trim() === "") {
      field = "";
      quoted = true;
    } else if (character === delimiter) {
      row.push(field);
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
      line += 1;
      rowLine = line;
    } else {
      field += character;
    }
  }
  if (field !== "" || row.length) endRow();
  return rows;
}

/* ---------- XLSX (a zip of XML files) ---------- */

function readZip(buffer) {
  const minimumEnd = Math.max(0, buffer.length - 65557);
  let end = -1;
  for (let offset = buffer.length - 22; offset >= minimumEnd; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end < 0) throw new ImportError("unreadable", "The workbook could not be opened.");
  const count = buffer.readUInt16LE(end + 10);
  let pointer = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    if (pointer + 46 > buffer.length || buffer.readUInt32LE(pointer) !== 0x02014b50) {
      throw new ImportError("unreadable", "The workbook could not be opened.");
    }
    const method = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.toString("utf8", pointer + 46, pointer + 46 + nameLength);
    entries.set(name, { method, compressedSize, localOffset });
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return {
    has: (name) => entries.has(name),
    names: () => Array.from(entries.keys()),
    text(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      const header = entry.localOffset;
      if (header + 30 > buffer.length || buffer.readUInt32LE(header) !== 0x04034b50) {
        throw new ImportError("unreadable", "The workbook could not be opened.");
      }
      const start = header + 30 + buffer.readUInt16LE(header + 26) + buffer.readUInt16LE(header + 28);
      const data = buffer.subarray(start, start + entry.compressedSize);
      if (entry.method === 0) return data.toString("utf8");
      if (entry.method !== 8) throw new ImportError("unreadable", "The workbook uses a compression FinPath can't read.");
      try {
        return inflateRawSync(data, { maxOutputLength: MAX_INFLATED_BYTES }).toString("utf8");
      } catch {
        throw new ImportError("unreadable", "The workbook could not be opened.");
      }
    },
  };
}

function decodeXml(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (match, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/_x([0-9a-f]{4})_/gi, (match, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

// Text of every <t> run inside a shared string or inline string, skipping phonetic hints.
function runText(xml) {
  const withoutPhonetics = xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "");
  let result = "";
  for (const match of withoutPhonetics.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)) {
    result += decodeXml(match[1] || "");
  }
  return result;
}

function attribute(attributes, name) {
  return attributes.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? null;
}

function columnIndex(reference) {
  const letters = /^([A-Z]+)/i.exec(reference || "")?.[1]?.toUpperCase();
  if (!letters) return null;
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function firstSheetPath(zip) {
  const workbook = zip.text("xl/workbook.xml") || "";
  const relationships = zip.text("xl/_rels/workbook.xml.rels") || "";
  const sheet = /<(?:\w+:)?sheet\b([^>]*)\/?>/.exec(workbook);
  const relationId = sheet ? attribute(sheet[1], "r:id") || attribute(sheet[1], "\\w+:id") : null;
  if (relationId) {
    for (const match of relationships.matchAll(/<(?:\w+:)?Relationship\b([^>]*)\/?>/g)) {
      if (attribute(match[1], "Id") !== relationId) continue;
      const target = attribute(match[1], "Target") || "";
      const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
      if (zip.has(path)) return path;
    }
  }
  return zip.names().filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort()[0] || null;
}

export function parseXlsx(buffer) {
  const zip = readZip(buffer);
  const sheetPath = firstSheetPath(zip);
  if (!sheetPath) throw new ImportError("unreadable", "The workbook has no worksheet.");
  const workbook = zip.text("xl/workbook.xml") || "";
  const date1904 = /date1904="(?:1|true)"/i.test(workbook);
  const sharedXml = zip.text("xl/sharedStrings.xml") || "";
  const shared = Array.from(sharedXml.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g), (match) => runText(match[1]));
  const sheet = zip.text(sheetPath) || "";
  const rows = [];
  let nextRowNumber = 1;
  for (const rowMatch of sheet.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const rowNumber = Number(attribute(rowMatch[1], "r")) || nextRowNumber;
    nextRowNumber = rowNumber + 1;
    const cells = [];
    let nextColumn = 0;
    for (const cellMatch of (rowMatch[2] || "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attributes = cellMatch[1];
      const body = cellMatch[2] || "";
      const column = columnIndex(attribute(attributes, "r")) ?? nextColumn;
      nextColumn = column + 1;
      if (column > 50) continue;
      const type = attribute(attributes, "t") || "n";
      const raw = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body)?.[1];
      let value = "";
      if (type === "s") value = shared[Number(raw)] ?? "";
      else if (type === "inlineStr") value = runText(body);
      else if (type === "str" || type === "d") value = raw === undefined ? "" : decodeXml(raw);
      else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
      else if (type === "e") value = "";
      else value = raw === undefined || raw === "" ? "" : Number(raw);
      cells[column] = value;
    }
    for (let index = 0; index < cells.length; index += 1) if (cells[index] === undefined) cells[index] = "";
    rows.push({ rowNumber, cells });
  }
  return { rows, date1904 };
}

/* ---------- Values ---------- */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function isoDate(year, month, day) {
  if (year < 1970 || year > 2100) return null;
  const value = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value ? null : value;
}

function fullYear(value) {
  const year = Number(value);
  return value.length === 2 ? 2000 + year : year;
}

function serialDate(serial, date1904) {
  if (!Number.isFinite(serial) || serial < 1 || serial > 73050) return null;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const day = new Date(epoch + Math.floor(serial) * 86400000);
  return isoDate(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
}

function monthNumber(name) {
  const index = MONTHS.indexOf(String(name).slice(0, 3).toLowerCase());
  return index < 0 ? null : index + 1;
}

// Budget sheets often write only "1st Nov" or "27th". Those borrow the year, and if needed the
// month, from fallbackMonth (YYYY-MM). A day past the month's end ("31st" in November) moves to
// the last day, since that's what "due on the 31st" means in a short month.
function partialDate(month, day, fallbackMonth) {
  if (!fallbackMonth || !Number.isInteger(day) || day < 1 || day > 31) return null;
  const [fallbackYear, fallbackMonthNumber] = fallbackMonth.split("-").map(Number);
  let year = fallbackYear;
  const resolvedMonth = month || fallbackMonthNumber;
  if (month) {
    // "Dec" in a January budget means last December, so pick the year nearest the fallback.
    if (month - fallbackMonthNumber > 6) year -= 1;
    if (fallbackMonthNumber - month > 6) year += 1;
  }
  const lastDay = new Date(Date.UTC(year, resolvedMonth, 0)).getUTCDate();
  const resolvedDay = Math.min(day, lastDay);
  const date = isoDate(year, resolvedMonth, resolvedDay);
  return date ? { date, inferred: true, clamped: resolvedDay !== day } : null;
}

const ORDINAL = "(\\d{1,2})(?:st|nd|rd|th)?";

/**
 * Read a date cell. Returns { date, inferred, clamped } or null.
 * Full dates use US order (month/day/year) unless the first number can only be a day.
 */
export function parseDateDetail(value, { date1904 = false, fallbackMonth = null } = {}) {
  if (typeof value === "number") {
    // A whole number 1-31 in a date column is a day of the month, not an 1900 serial date.
    if (Number.isInteger(value) && value >= 1 && value <= 31) return partialDate(null, value, fallbackMonth);
    const date = serialDate(value, date1904);
    return date ? { date } : null;
  }
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!text) return null;
  const full = (date) => (date ? { date } : null);
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/.exec(text);
  if (match) return full(isoDate(Number(match[1]), Number(match[2]), Number(match[3])));
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:$|\s)/.exec(text);
  if (match) {
    let [month, day] = [Number(match[1]), Number(match[2])];
    if (month > 12 && day <= 12) [month, day] = [day, month];
    return full(isoDate(fullYear(match[3]), month, day));
  }
  match = new RegExp(`^${ORDINAL}[-\\s]+(?:of\\s+)?([a-z]{3,9})\\.?[-\\s,]+(\\d{4}|\\d{2})$`, "i").exec(text);
  if (match && monthNumber(match[2])) return full(isoDate(fullYear(match[3]), monthNumber(match[2]), Number(match[1])));
  match = new RegExp(`^(?:[a-z]{3,9},?\\s+)?([a-z]{3,9})\\.?\\s+${ORDINAL},?\\s+(\\d{4})$`, "i").exec(text);
  if (match && monthNumber(match[1])) return full(isoDate(Number(match[3]), monthNumber(match[1]), Number(match[2])));
  if (/^\d{5}(\.\d+)?$/.test(text)) return full(serialDate(Number(text), date1904));

  // No year: "1st Nov", "Nov 1st", "11/1", or just a day such as "27th".
  match = new RegExp(`^${ORDINAL}[-\\s]+(?:of\\s+)?([a-z]{3,9})\\.?$`, "i").exec(text);
  if (match && monthNumber(match[2])) return partialDate(monthNumber(match[2]), Number(match[1]), fallbackMonth);
  match = new RegExp(`^([a-z]{3,9})\\.?[-\\s]+${ORDINAL}$`, "i").exec(text);
  if (match && monthNumber(match[1])) return partialDate(monthNumber(match[1]), Number(match[2]), fallbackMonth);
  match = /^(\d{1,2})[/-](\d{1,2})$/.exec(text);
  if (match) {
    let [month, day] = [Number(match[1]), Number(match[2])];
    if (month > 12 && day <= 12) [month, day] = [day, month];
    return month >= 1 && month <= 12 ? partialDate(month, day, fallbackMonth) : null;
  }
  match = new RegExp(`^${ORDINAL}$`, "i").exec(text);
  if (match) return partialDate(null, Number(match[1]), fallbackMonth);
  return null;
}

export function parseDate(value, options) {
  return parseDateDetail(value, options)?.date ?? null;
}

// "Nov 2026 Budget Tracker.xlsx" -> "2026-11"; "spending 2026-11.csv" -> "2026-11".
export function monthFromText(value) {
  const text = String(value ?? "");
  let match = /(?:^|[^a-z])(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])[\s_.,'-]*((?:19|20)\d{2})(?!\d)/i.exec(text);
  if (match) return `${match[2]}-${String(monthNumber(match[1])).padStart(2, "0")}`;
  match = /(?:^|\D)((?:19|20)\d{2})[-_. ](0[1-9]|1[0-2])(?!\d)/.exec(text);
  return match ? `${match[1]}-${match[2]}` : null;
}

// Signed cents: "-12.50", "(12.50)", "$1,234.56", "12.50 CR" (credit, so negative).
export function parseAmount(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const cents = Math.round(value * 100);
    return Math.abs(cents) <= MAX_AMOUNT_CENTS ? cents : null;
  }
  let text = String(value ?? "").trim();
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (/\s*cr$/i.test(text)) {
    negative = !negative;
    text = text.replace(/\s*cr$/i, "");
  }
  text = text.replace(/usd/gi, "").replace(/[$\s,]/g, "");
  if (/^[-+]/.test(text)) {
    negative = text[0] === "-" ? !negative : negative;
    text = text.slice(1);
  } else if (/-$/.test(text)) {
    negative = !negative;
    text = text.slice(0, -1);
  }
  text = text.replace(/^\$/, "");
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  if (!Number.isSafeInteger(cents) || cents > MAX_AMOUNT_CENTS) return null;
  return negative ? -cents : cents;
}

function cleanText(value, maximum) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maximum);
}

export function normalizeLabel(value) {
  return String(value ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}

/* ---------- Columns ---------- */

const HEADERS = {
  date: ["date", "due date", "date due", "paid date", "date paid", "payment date", "transaction date", "trans date", "transaction posted date", "posted date", "post date", "posting date", "purchase date", "day"],
  description: ["description", "desc", "details", "merchant", "merchant name", "payee", "name", "item", "vendor", "store", "expense", "transaction", "transaction description", "memo", "narrative", "note", "notes"],
  amount: ["amount", "amt", "debit", "debit amount", "withdrawal", "withdrawals", "spent", "spend", "cost", "price", "total", "charge", "charges", "outflow", "value", "amount usd"],
  category: ["category", "categories", "group", "budget category", "spending category"],
};

// Looser second pass for headers such as "Item description" or "Amount ($)".
const HEADER_WORDS = {
  date: ["date"],
  description: ["description", "merchant", "payee", "details"],
  amount: ["amount", "debit"],
  category: ["category"],
};

function headerColumns(cells) {
  const labels = cells.map((cell) => normalizeLabel(cell));
  const columns = {};
  const free = (position) => !Object.values(columns).includes(position);
  for (const [field, names] of Object.entries(HEADERS)) {
    for (const name of names) {
      const index = labels.findIndex((label, position) => label === name && free(position));
      if (index >= 0) {
        columns[field] = index;
        break;
      }
    }
  }
  for (const [field, words] of Object.entries(HEADER_WORDS)) {
    if (columns[field] !== undefined) continue;
    const index = labels.findIndex((label, position) => free(position) && words.some((word) => label.split(" ").includes(word)));
    if (index >= 0) columns[field] = index;
  }
  return columns.date !== undefined && columns.amount !== undefined ? columns : null;
}

function isBlank(cells) {
  return cells.every((cell) => String(cell ?? "").trim() === "");
}

function locateColumns(rows, options) {
  const candidates = rows.filter((row) => !isBlank(row.cells)).slice(0, 10);
  for (const row of candidates) {
    const columns = headerColumns(row.cells);
    if (columns) return { columns, headerRowNumber: row.rowNumber };
  }
  // No header row: assume the documented order Date, Description, Amount.
  const first = candidates[0];
  if (first && parseDate(first.cells[0], options) && parseAmount(first.cells[2]) !== null) {
    return { columns: { date: 0, description: 1, amount: 2 }, headerRowNumber: null };
  }
  throw new ImportError("columns", "FinPath couldn't find Date, Description and Amount columns.");
}

/* ---------- Categories ---------- */

const KEYWORDS = [
  ["Dining", ["restaurant", "starbucks", "dunkin", "mcdonald", "mcdonalds", "chick fil a", "chipotle", "taco bell", "wendys", "burger king", "subway", "panera", "dominos", "pizza", "doordash", "uber eats", "ubereats", "grubhub", "cafe", "coffee", "diner", "grill", "sonic drive in", "panda express"]],
  ["Groceries", ["grocery", "groceries", "kroger", "safeway", "aldi", "publix", "whole foods", "trader joe", "trader joes", "h e b", "heb", "wegmans", "meijer", "food lion", "sprouts", "albertsons", "costco", "sams club", "piggly wiggly", "winco", "harris teeter"]],
  ["Gas", ["shell", "exxon", "exxonmobil", "chevron", "mobil", "sunoco", "marathon", "speedway", "circle k", "wawa", "sheetz", "valero", "quiktrip", "citgo", "fuel", "gas station", "buc ee s", "bucees"]],
  ["Transportation", ["uber", "lyft", "parking", "toll", "tolls", "transit", "metro", "amtrak", "ez pass", "e zpass"]],
  ["Streaming", ["netflix", "hulu", "spotify", "disney plus", "disneyplus", "hbo", "youtube premium", "paramount", "peacock", "apple music", "audible"]],
  ["Phone & internet", ["verizon", "at and t", "att", "t mobile", "tmobile", "comcast", "xfinity", "spectrum", "cox communications", "mint mobile"]],
  ["Utilities", ["electric", "electricity", "energy", "water bill", "utility", "utilities", "duke energy", "pg and e", "con edison"]],
  ["Medical", ["pharmacy", "cvs", "walgreens", "rite aid", "doctor", "dental", "dentist", "clinic", "hospital", "medical", "urgent care", "optometry"]],
  ["Insurance", ["geico", "progressive", "state farm", "allstate", "insurance", "usaa"]],
  ["Shopping", ["amazon", "amzn", "target", "walmart", "best buy", "home depot", "lowes", "ebay", "etsy", "tj maxx", "marshalls", "ross stores", "kohls", "macys", "ikea"]],
  ["Fitness", ["gym", "planet fitness", "fitness", "la fitness", "peloton"]],
  ["Rent", ["rent"]],
];

function containsPhrase(haystack, phrase) {
  return phrase.length > 0 && ` ${haystack} `.includes(` ${phrase} `);
}

// Category for a row: the file's own category column, then one of the user's existing
// categories named in the description, then common US merchant keywords.
export function categoryFor(description, { fileCategory = "", knownCategories = [] } = {}) {
  const own = cleanText(fileCategory, 60);
  const known = new Map(knownCategories.map((name) => [normalizeLabel(name), cleanText(name, 60)]).filter(([key]) => key.length >= 3));
  if (own) return known.get(normalizeLabel(own)) || own;
  const normalized = normalizeLabel(description);
  const knownMatch = Array.from(known).sort((left, right) => right[0].length - left[0].length)
    .find(([key]) => key !== normalizeLabel(UNCATEGORIZED) && containsPhrase(normalized, key));
  if (knownMatch) return knownMatch[1];
  for (const [category, words] of KEYWORDS) {
    if (words.some((word) => containsPhrase(normalized, word))) return known.get(normalizeLabel(category)) || category;
  }
  return UNCATEGORIZED;
}

/* ---------- Whole file ---------- */

export function fileKind(fileName = "", buffer = Buffer.alloc(0)) {
  const extension = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() || "";
  if (extension === "xlsx" || extension === "xlsm") return "xlsx";
  if (extension === "csv" || extension === "txt" || extension === "tsv") return "csv";
  if (extension === "xls" || extension === "numbers" || extension === "ods") return "unsupported";
  if (buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50) return "xlsx";
  return "unsupported";
}

function tableFrom(buffer, kind) {
  if (kind === "xlsx") return parseXlsx(buffer);
  if (buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50) return parseXlsx(buffer);
  const text = buffer.toString("utf8");
  if (text.includes("\u0000")) throw new ImportError("unreadable", "The file isn't plain text.");
  return { rows: parseCsv(text), date1904: false };
}

/**
 * Parse a spreadsheet into spending rows.
 * Returns { rows: [{ rowNumber, date, description, category, amountCents }], skipped: [{ rowNumber, reason, text }] }.
 * Throws ImportError for files that can't be used at all.
 */
export function readSpendingFile(buffer, fileName, { knownCategories = [], fallbackMonth = null } = {}) {
  if (!buffer || !buffer.length) throw new ImportError("empty", "The file is empty.");
  if (buffer.length > IMPORT_MAX_BYTES) throw new ImportError("size", "The file is over 2 MB.");
  const kind = fileKind(fileName, buffer);
  if (kind === "unsupported") throw new ImportError("type", "Only .csv and .xlsx files can be imported.");
  const { rows, date1904 } = tableFrom(buffer, kind);
  const assumedMonth = fallbackMonth || monthFromText(fileName);
  const options = { date1904, fallbackMonth: assumedMonth };
  const { columns, headerRowNumber } = locateColumns(rows, options);
  const body = rows.filter((row) => row.rowNumber !== headerRowNumber && !isBlank(row.cells)
    && (headerRowNumber === null || row.rowNumber > headerRowNumber));
  if (!body.length) throw new ImportError("empty", "The file has no rows under the header.");
  if (body.length > IMPORT_MAX_ROWS) throw new ImportError("rows", `The file has more than ${IMPORT_MAX_ROWS} rows.`);

  const parsed = body.map((row) => {
    const cell = (field) => (columns[field] === undefined ? "" : row.cells[columns[field]] ?? "");
    const description = cleanText(cell("description"), 120);
    const when = parseDateDetail(cell("date"), options);
    return {
      rowNumber: row.rowNumber,
      text: row.cells.map((value) => cleanText(value, 40)).filter(Boolean).join(" | ").slice(0, 140),
      date: when?.date || null,
      inferred: Boolean(when?.inferred),
      clamped: Boolean(when?.clamped),
      rawDate: cleanText(cell("date"), 30),
      amountCents: parseAmount(cell("amount")),
      rawAmount: cleanText(cell("amount"), 30),
      description,
      fileCategory: cleanText(cell("category"), 60),
    };
  });

  // Bank exports list purchases as negative numbers; personal trackers list them as positive.
  const signs = parsed.filter((row) => row.date && row.amountCents);
  const negatives = signs.filter((row) => row.amountCents < 0).length;
  const spendingSign = negatives > signs.length - negatives ? -1 : 1;

  const result = { rows: [], skipped: [], spendingSign, assumedMonth, inferredCount: 0, clampedCount: 0 };
  for (const row of parsed) {
    const skip = (reason) => result.skipped.push({ rowNumber: row.rowNumber, reason, text: row.text });
    if (!row.date) {
      skip(row.rawDate ? `Date "${row.rawDate}" isn't a date FinPath recognizes` : "No date");
      continue;
    }
    if (row.amountCents === null) {
      skip(row.rawAmount ? `Amount "${row.rawAmount}" isn't a number` : "No amount");
      continue;
    }
    if (row.amountCents === 0) {
      skip("Amount is zero");
      continue;
    }
    if (Math.sign(row.amountCents) !== spendingSign) {
      skip(spendingSign < 0 ? "Positive amount: a refund, payment or deposit" : "Negative amount: a refund or credit");
      continue;
    }
    const description = row.description || row.fileCategory || "Imported expense";
    if (row.inferred) result.inferredCount += 1;
    if (row.clamped) result.clampedCount += 1;
    result.rows.push({
      rowNumber: row.rowNumber,
      date: row.date,
      description,
      category: categoryFor(description, { fileCategory: row.fileCategory, knownCategories }),
      amountCents: Math.abs(row.amountCents),
    });
  }
  return result;
}

/**
 * Split parsed rows against what is already saved.
 * exact: same date, amount and description as a saved entry (already imported or typed in).
 * possible: same date and amount, different wording (for example a manual "Groceries" entry).
 */
export function matchExisting(rows, existing) {
  const pool = new Map();
  for (const entry of existing) {
    const key = `${entry.entry_date}|${entry.amount_cents}`;
    if (!pool.has(key)) pool.set(key, []);
    pool.get(key).push(entry);
  }
  const take = (key, predicate) => {
    const list = pool.get(key) || [];
    const index = list.findIndex(predicate);
    return index < 0 ? null : list.splice(index, 1)[0];
  };
  const fresh = [];
  const exact = [];
  const pending = [];
  for (const row of rows) {
    const key = `${row.date}|${row.amountCents}`;
    const label = normalizeLabel(row.description);
    const twin = take(key, (entry) => normalizeLabel(entry.note) === label || normalizeLabel(entry.category) === label);
    if (twin) exact.push({ ...row, matched: twin.note || twin.category });
    else pending.push(row);
  }
  const possible = [];
  for (const row of pending) {
    const near = take(`${row.date}|${row.amountCents}`, () => true);
    if (near) possible.push({ ...row, matched: near.note ? `${near.category}: ${near.note}` : near.category });
    else fresh.push(row);
  }
  return { fresh, possible, exact };
}

// A small example file in the documented layout, dated in the given month (YYYY-MM).
export function sampleCsv(monthKey) {
  const [year, month] = monthKey.split("-");
  const day = (value) => `${month}/${String(value).padStart(2, "0")}/${year}`;
  return [
    "Date,Description,Amount",
    `${day(1)},Kroger groceries,84.12`,
    `${day(2)},Shell gas,41.30`,
    `${day(3)},Netflix,15.49`,
    `${day(5)},Chipotle lunch,13.85`,
    `${day(7)},Target household items,52.60`,
    "",
  ].join("\r\n");
}
