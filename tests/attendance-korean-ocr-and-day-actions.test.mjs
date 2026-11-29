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
  assert.equal(ctx.getAttendanceOcrLanguage([{ name: "龙哥" }]), "chi_sim+vie+eng");
  assert.equal(ctx.getAttendanceOcrLanguage([{ name: "천여운" }, { name: "龙哥" }]), "kor+chi_sim+vie+eng");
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

test("analyzeAttendanceOcrFiles uses pure vie+eng base pass plus dedicated kor and chi_sim passes", () => {
  const fnStart = source.indexOf("async function analyzeAttendanceOcrFiles(");
  const fnEnd = source.indexOf("function applyAttendanceOcrReview(");
  assert.ok(fnStart !== -1 && fnEnd > fnStart);
  const body = source.slice(fnStart, fnEnd);
  assert.ok(body.includes('const baseLang = "vie+eng"'));
  assert.ok(body.includes('Tesseract.recognize(contrast, "kor"'));
  assert.ok(body.includes('Tesseract.recognize(contrast, "chi_sim"'));
  assert.ok(!body.includes('Tesseract.recognize(canvas, "eng"'));
  assert.ok(!body.includes("Tesseract.recognize(contrast, 'eng'"));
});

test("mergeAsianOcrWordsIntoRows protects Latin/Vietnamese and Hangul rows from being overwritten", () => {
  const ctx = load(["buildAttendanceCpOcrRows", "mergeAsianOcrWordsIntoRows"]);
  const baseWords = [
    { text: "CHECKENBALL", confidence: 88, bbox: { x0: 10, y0: 10, x1: 120, y1: 30 } },
    { text: "garbled_kor", confidence: 20, bbox: { x0: 10, y0: 60, x1: 70, y1: 80 } },
    { text: "200,000", confidence: 90, bbox: { x0: 200, y0: 60, x1: 280, y1: 80 } },
    { text: "garbled_chi", confidence: 18, bbox: { x0: 10, y0: 110, x1: 70, y1: 130 } }
  ];
  const korWords = [
    { text: "애 60648 시 L", confidence: 30, bbox: { x0: 10, y0: 10, x1: 120, y1: 30 } },
    { text: "유관순", confidence: 75, bbox: { x0: 10, y0: 60, x1: 80, y1: 80 } }
  ];
  const chiWords = [
    { text: "只如人金", confidence: 40, bbox: { x0: 10, y0: 60, x1: 80, y1: 80 } },
    { text: "龙哥哥", confidence: 75, bbox: { x0: 10, y0: 110, x1: 80, y1: 130 } }
  ];
  const afterKor = ctx.mergeAsianOcrWordsIntoRows(baseWords, korWords, /[\uAC00-\uD7AF]/);
  const afterChi = ctx.mergeAsianOcrWordsIntoRows(afterKor, chiWords, /[\u4E00-\u9FFF]/);
  const rows = ctx.buildAttendanceCpOcrRows(afterChi).map(r => r.words.map(w => w.text).join(" "));
  assert.deepEqual([...rows].sort(), ["CHECKENBALL", "유관순 200,000", "龙哥哥"].sort());
});
