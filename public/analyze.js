/**
 * Callback Clock analysis core. Pure functions, no I/O, no network.
 * Runs in the browser (the CSV never leaves the user's machine) and in Node tests.
 */

export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ROWS = 100000;

/** RFC 4180-ish CSV parser with delimiter sniffing, quotes, CRLF and BOM. */
export function parseCSV(text) {
  if (typeof text !== "string") throw new TypeError("CSV text must be a string");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const ch of firstLine) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch]++;
  }
  const delim = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] > 0
    ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] : ",";

  const rows = [];
  let row = [], field = "", i = 0, inQuotes = false;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === "") { inQuotes = true; i++; continue; }
    if (ch === delim) { row.push(field); field = ""; i++; continue; }
    if (ch === "\r" || ch === "\n") {
      row.push(field); field = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      if (rows.length > MAX_ROWS + 1) throw new RangeError(`More than ${MAX_ROWS} rows`);
      row = [];
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  if (rows.length === 0) return { headers: [], records: [] };
  const headers = rows[0].map((h) => h.trim());
  const records = rows.slice(1).map((r) => {
    const o = {};
    headers.forEach((h, idx) => { o[h] = (r[idx] ?? "").trim(); });
    return o;
  });
  return { headers, records };
}

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Ordered: earlier patterns win. Each matcher tests the normalized header.
const FIELD_PATTERNS = {
  name: [/^(full )?name$/, /^lead name$/, /^contact( name)?$/, /^customer( name)?$/, /^client( name)?$/, /^(?!(first|last|middle|company|business|file|user) )(.* )?name$/],
  firstName: [/^first name$/, /^firstname$/],
  lastName: [/^last name$/, /^lastname$/],
  email: [/^e ?mail( address)?$/, /email/],
  phone: [/^(phone|mobile|cell)( number)?$/, /phone|mobile/],
  created: [/^(create|created|creation) (date|at|on)$/, /^date (created|added)$/, /^created$/, /^lead date$/, /^(submitted|received)( at| on| date)?$/, /became a lead/],
  lastActivity: [/^last (activity|contact|contacted|touch|engagement|call|outreach)( date| at| on)?$/, /^last contacted$/, /last (activity|contact|touch|engagement)/, /^date of last (activity|contact)$/],
  status: [/^(lead )?status$/, /^(deal |pipeline |lifecycle |lead )?stage$/, /status|stage/],
  owner: [/^(contact |lead |deal )?owner$/, /^assigned( to)?$/, /^(sales )?rep$/, /owner|assigned|salesperson/],
  value: [/^(deal )?(amount|value)$/, /^(estimate|job value|quote|est value|estimated value)$/, /amount|value|revenue/],
  source: [/^(lead )?source$/, /source|channel/],
};

/** Guess which column holds which field. Returns { field: headerName | null }. */
export function detectColumns(headers) {
  const used = new Set();
  const mapping = {};
  for (const [field, patterns] of Object.entries(FIELD_PATTERNS)) {
    mapping[field] = null;
    outer: for (const re of patterns) {
      for (const h of headers) {
        if (used.has(h)) continue;
        if (re.test(norm(h))) { mapping[field] = h; used.add(h); break outer; }
      }
    }
  }
  return mapping;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** Parse common CRM date formats. US order (M/D/Y) for slash dates. Returns ms or null. */
export function parseDate(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i))) {
    if (m[7]) { const t = Date.parse(s.replace(" ", "T")); return Number.isFinite(t) ? t : null; }
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  }
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i))) {
    let year = +m[3]; if (year < 100) year += 2000;
    let hour = +(m[4] ?? 0);
    if (m[7]) { hour = hour % 12 + (m[7].toLowerCase() === "pm" ? 12 : 0); }
    const month = +m[1] - 1, day = +m[2];
    if (month > 11 || day > 31 || day < 1) return null;
    return Date.UTC(year, month, day, hour, +(m[5] ?? 0), +(m[6] ?? 0));
  }
  if ((m = s.match(/^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/i)) && m[1].toLowerCase() in MONTHS) {
    return Date.UTC(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  }
  if (/^\d{10,13}$/.test(s)) { const n = +s; return s.length === 10 ? n * 1000 : n; }
  return null;
}

export function parseMoney(raw) {
  if (!raw) return null;
  const n = Number(String(raw).replace(/[$,\s]|usd/gi, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const CLOSED = /\b(won|lost|closed|customer|dead|disqualified|unqualified|not interested|booked|sold|completed?|archived|junk|spam|duplicate|do not contact|dnc)\b/i;
const DAY = 86400000;

/**
 * Rank open leads that need a callback.
 * options: { now: ms, staleDays: number }
 */
export function analyze(records, mapping, options = {}) {
  const now = options.now ?? Date.now();
  const staleDays = options.staleDays ?? 3;
  const get = (r, f) => (mapping[f] ? (r[mapping[f]] ?? "").trim() : "");
  const hasActivityCol = !!mapping.lastActivity;
  const hasOwnerCol = !!mapping.owner;

  const leads = [];
  let closed = 0, undated = 0;
  for (const [index, r] of records.entries()) {
    const status = get(r, "status");
    if (status && CLOSED.test(status)) { closed++; continue; }
    const name = get(r, "name") || [get(r, "firstName"), get(r, "lastName")].filter(Boolean).join(" ")
      || get(r, "email") || get(r, "phone") || `Row ${index + 2}`;
    const created = parseDate(get(r, "created"));
    const last = parseDate(get(r, "lastActivity"));
    const owner = get(r, "owner");
    const value = parseMoney(get(r, "value"));
    const reasons = [];
    let kind = null;
    let since = null;

    if (hasActivityCol && last === null) {
      kind = "never_contacted"; since = created;
      reasons.push("No contact is logged for this lead.");
    } else if (last !== null && now - last > staleDays * DAY) {
      kind = "gone_cold"; since = last;
      reasons.push(`Last logged contact was ${Math.floor((now - last) / DAY)} days ago.`);
    } else if (!hasActivityCol && created !== null && now - created > staleDays * DAY) {
      kind = "aging"; since = created;
      reasons.push(`Open for ${Math.floor((now - created) / DAY)} days (your export has no last-contact column).`);
    }
    if (hasOwnerCol && !owner) reasons.push("Nobody is assigned to follow up.");
    if (!kind && !(hasOwnerCol && !owner)) continue;
    if (!kind) kind = "no_owner";

    const daysWaiting = since !== null ? Math.max(0, (now - since) / DAY) : null;
    if (daysWaiting === null) undated++;
    // Fresher neglected leads are the most recoverable, so recency is weighted
    // up, not down: a 4-day-old untouched lead outranks a 200-day-old one.
    const recency = daysWaiting === null ? 0.5 : 1 / (1 + Math.max(0, daysWaiting - staleDays) / 14);
    const kindWeight = { never_contacted: 1.5, gone_cold: 1.2, aging: 1.0, no_owner: 0.8 }[kind];
    const valueWeight = value ? 1 + Math.log10(1 + value) / 4 : 1;
    const ownerWeight = hasOwnerCol && !owner ? 1.15 : 1;
    const score = Math.round(100 * recency * kindWeight * valueWeight * ownerWeight);

    leads.push({
      row: index + 2, name, email: get(r, "email"), phone: get(r, "phone"),
      status, owner, source: get(r, "source"), value, kind, reasons,
      daysWaiting: daysWaiting === null ? null : Math.floor(daysWaiting), score,
    });
  }
  leads.sort((a, b) => b.score - a.score || (a.daysWaiting ?? 1e9) - (b.daysWaiting ?? 1e9));

  const open = records.length - closed;
  const valued = leads.filter((l) => l.value !== null);
  const waits = leads.map((l) => l.daysWaiting).filter((d) => d !== null).sort((a, b) => a - b);
  return {
    summary: {
      total: records.length, closed, open, flagged: leads.length,
      neverContacted: leads.filter((l) => l.kind === "never_contacted").length,
      goneCold: leads.filter((l) => l.kind === "gone_cold").length,
      aging: leads.filter((l) => l.kind === "aging").length,
      noOwner: hasOwnerCol ? leads.filter((l) => !l.owner).length : null,
      valueAtRisk: valued.length ? valued.reduce((s, l) => s + l.value, 0) : null,
      medianDaysWaiting: waits.length ? waits[Math.floor(waits.length / 2)] : null,
      undated, staleDays,
      warnings: [
        ...(!mapping.lastActivity ? ["No last-contact column found; leads are judged by age only."] : []),
        ...(!mapping.created && !mapping.lastActivity ? ["No date columns found; leads can't be aged."] : []),
        ...(!mapping.status ? ["No status column found; closed or won leads may be included."] : []),
      ],
    },
    leads,
  };
}

const csvCell = (v) => {
  let s = v === null || v === undefined ? "" : String(v);
  // Neutralize spreadsheet formula injection from untrusted CRM text.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCallListCSV(leads) {
  const header = ["Priority", "Name", "Phone", "Email", "Why", "Days waiting", "Status", "Owner", "Value", "Source row"];
  const lines = [header.join(",")];
  leads.forEach((l, i) => lines.push([
    i + 1, l.name, l.phone, l.email, l.reasons.join(" "), l.daysWaiting ?? "", l.status, l.owner,
    l.value ?? "", l.row,
  ].map(csvCell).join(",")));
  return lines.join("\r\n") + "\r\n";
}
