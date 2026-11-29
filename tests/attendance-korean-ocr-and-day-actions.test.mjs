import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");

function load(names, globals = {}) {
  const context = vm.createContext({ console, Date, ...globals });
  for (const name of names) {
    const match = new RegExp(`^    (?:async )?function ${name}\\(`, "m").exec(source);
    assert.ok(match, `Missing function ${name}`);
    const end = source.indexOf("\n    }", match.index) + 6;
    vm.runInContext(source.slice(match.index, end), context);
  }
  return context;
}

test("attendance OCR language enables Korean when guild has Korean member names", () => {
  const ctx = load(["getAttendanceOcrLanguage"]);
  assert.equal(ctx.getAttendanceOcrLanguage([{ name: "Xộp" }, { name: "Hangltt" }]), "vie+eng");
  assert.equal(ctx.getAttendanceOcrLanguage([{ name: "Xộp" }, { name: "안중근" }]), "kor+vie+eng");
  assert.equal(ctx.getAttendanceOcrLanguage([{ name: "천여운" }]), "kor+vie+eng");
});

test("attendance OCR matches Korean character names", () => {
  const ctx = load(["normalizeAttendanceOcrName", "attendanceOcrSimilarity", "matchAttendanceOcrWord"]);
  const members = [
    { id: "m1", name: "안중근" },
    { id: "m2", name: "천여운" },
    { id: "m3", name: "Xộp" }
  ];
  assert.equal(ctx.matchAttendanceOcrWord("안중근", members)?.member.id, "m1");
  assert.equal(ctx.matchAttendanceOcrWord("천여운", members)?.member.id, "m2");
  assert.equal(ctx.matchAttendanceOcrWord("Xop", members)?.member.id, "m3");
});

test("formatAttendanceDateLabel formats date with Vietnamese weekday and full year", () => {
  const ctx = load(["formatAttendanceDateLabel"]);
  assert.equal(ctx.formatAttendanceDateLabel(new Date(2026, 10, 25)), "T4 25/11/2026");
  assert.equal(ctx.formatAttendanceDateLabel(new Date(2026, 10, 29)), "CN 29/11/2026");
});

test("analyzeAttendanceOcrFiles uses multi-lang OCR instead of hardcoded eng", () => {
  const fnStart = source.indexOf("async function analyzeAttendanceOcrFiles(");
  const fnEnd = source.indexOf("function applyAttendanceOcrReview(");
  assert.ok(fnStart !== -1 && fnEnd > fnStart);
  const body = source.slice(fnStart, fnEnd);
  assert.ok(body.includes("getAttendanceOcrLanguage(members)"));
  assert.ok(!body.includes('Tesseract.recognize(canvas, "eng"'));
  assert.ok(!body.includes("Tesseract.recognize(contrast, 'eng'"));
});
