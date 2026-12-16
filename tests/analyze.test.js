import assert from "node:assert/strict";
import test from "node:test";
import { parseCSV, detectColumns, parseDate, analyze, toCallListCSV } from "../public/analyze.js";

const NOW = Date.UTC(2026, 11, 16, 12);
const DAY = 86400000;
const d = (n) => new Date(NOW - n * DAY).toISOString().slice(0, 10);

test("parses quotes, escaped quotes, CRLF, BOM, blank lines and semicolons", () => {
  const { headers, records } = parseCSV('﻿Name,Notes\r\n"Lee, Pat","said ""call me"""\r\n\r\nKim,ok');
  assert.deepEqual(headers, ["Name", "Notes"]);
  assert.deepEqual(records, [{ Name: "Lee, Pat", Notes: 'said "call me"' }, { Name: "Kim", Notes: "ok" }]);
  assert.deepEqual(parseCSV("a;b\n1;2").records, [{ a: "1", b: "2" }]);
  assert.deepEqual(parseCSV('a,b\n"multi\nline",2').records, [{ a: "multi\nline", b: "2" }]);
});

test("detects HubSpot, Jobber-style and generic headers", () => {
  const hub = detectColumns(["First Name", "Last Name", "Email", "Phone Number", "Create Date",
    "Last Activity Date", "Lead Status", "Contact owner", "Amount"]);
  assert.equal(hub.firstName, "First Name");
  assert.equal(hub.created, "Create Date");
  assert.equal(hub.lastActivity, "Last Activity Date");
  assert.equal(hub.status, "Lead Status");
  assert.equal(hub.owner, "Contact owner");
  assert.equal(hub.value, "Amount");
  const generic = detectColumns(["Customer", "Mobile", "Date Created", "Last Contacted", "Stage", "Assigned To", "Estimate"]);
  assert.equal(generic.name, "Customer");
  assert.equal(generic.phone, "Mobile");
  assert.equal(generic.created, "Date Created");
  assert.equal(generic.lastActivity, "Last Contacted");
  assert.equal(generic.owner, "Assigned To");
  assert.equal(generic.value, "Estimate");
});

test("parses common CRM date formats and rejects junk", () => {
  assert.equal(parseDate("2026-12-01"), Date.UTC(2026, 11, 1));
  assert.equal(parseDate("12/01/2026"), Date.UTC(2026, 11, 1));
  assert.equal(parseDate("12/1/26 3:05 PM"), Date.UTC(2026, 11, 1, 15, 5));
  assert.equal(parseDate("Dec 1, 2026"), Date.UTC(2026, 11, 1));
  assert.equal(parseDate("2026-12-01T10:00:00Z"), Date.UTC(2026, 11, 1, 10));
  for (const bad of ["", "soon", "13/45/2026", null]) assert.equal(parseDate(bad), null);
});

test("flags never-contacted, cold and unowned leads, skips closed and recent", () => {
  const { records } = parseCSV([
    "Name,Create Date,Last Activity Date,Lead Status,Owner,Amount",
    `Never,${d(4)},,New,,5000`,
    `Cold,${d(20)},${d(10)},Open,Sam,`,
    `Fresh,${d(2)},${d(1)},Open,Sam,`,
    `Won,${d(30)},${d(25)},Closed Won,Sam,`,
    `Lost,${d(30)},${d(25)},Lost,Sam,`,
    `Unowned,${d(5)},${d(0)},Open,,`,
  ].join("\n"));
  const r = analyze(records, detectColumns(Object.keys(records[0])), { now: NOW, staleDays: 3 });
  assert.equal(r.summary.total, 6);
  assert.equal(r.summary.closed, 2);
  assert.equal(r.summary.open, 4);
  assert.deepEqual(r.leads.map((l) => [l.name, l.kind]), [
    ["Never", "never_contacted"], ["Cold", "gone_cold"], ["Unowned", "no_owner"],
  ]);
  assert.equal(r.summary.valueAtRisk, 5000);
  assert.equal(r.leads[0].daysWaiting, 4);
});

test("recent neglected leads outrank ancient ones of the same kind", () => {
  const { records } = parseCSV(`Name,Created,Last Contacted\nOld,${d(300)},${d(290)}\nRecent,${d(6)},${d(5)}`);
  const r = analyze(records, detectColumns(["Name", "Created", "Last Contacted"]), { now: NOW });
  assert.deepEqual(r.leads.map((l) => l.name), ["Recent", "Old"]);
});

test("without a last-contact column, falls back to lead age and warns", () => {
  const { records } = parseCSV(`Name,Created\nA,${d(10)}\nB,${d(1)}`);
  const r = analyze(records, detectColumns(["Name", "Created"]), { now: NOW });
  assert.deepEqual(r.leads.map((l) => [l.name, l.kind]), [["A", "aging"]]);
  assert.ok(r.summary.warnings.some((w) => /last-contact/.test(w)));
  assert.ok(r.summary.warnings.some((w) => /status/.test(w)));
});

test("call list CSV escapes commas/quotes and neutralizes formula injection", () => {
  const csv = toCallListCSV([{ name: '=HYPERLINK("x")', phone: "+1 555", email: "a@b.c", reasons: ['Said "later", twice.'],
    daysWaiting: 3, status: "New", owner: "", value: 10, row: 2 }]);
  const line = csv.split("\r\n")[1];
  assert.match(line, /^1,"'=HYPERLINK\(""x""\)",'\+1 555,a@b\.c,"Said ""later"", twice\.",3,New,,10,2$/);
});
