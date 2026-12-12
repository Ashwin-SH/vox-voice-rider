import { test } from "node:test";
import assert from "node:assert/strict";
import { interpret, extractAmount, isTerseConfirm, terseAnswer } from "../lib/interpret";

test("maps multilingual accept phrases → ACCEPT_ORDER", () => {
  assert.equal(interpret("accept").intent, "ACCEPT_ORDER");
  assert.equal(interpret("haan le lo").intent, "ACCEPT_ORDER");
  assert.equal(interpret("howdu swikarishu").intent, "ACCEPT_ORDER");
});

test("common STT mishears of 'accept' still map → ACCEPT_ORDER", () => {
  assert.equal(interpret("except").intent, "ACCEPT_ORDER");   // the reported mishear
  assert.equal(interpret("excerpt").intent, "ACCEPT_ORDER");
  assert.equal(interpret("I accept this one").intent, "ACCEPT_ORDER");
});

test("maps delivered phrases → MARK_DELIVERED", () => {
  assert.equal(interpret("delivered").intent, "MARK_DELIVERED");
  assert.equal(interpret("pahuncha diya").intent, "MARK_DELIVERED");
  assert.equal(interpret("parcel de diya").intent, "MARK_DELIVERED");
});

test("maps pickup / call / next / emergency", () => {
  assert.equal(interpret("parcel uthaya").intent, "MARK_PICKED_UP");
  assert.equal(interpret("customer ko call karo").intent, "CALL_CUSTOMER");
  assert.equal(interpret("next order").intent, "NEXT_ORDER");
  assert.equal(interpret("emergency help").intent, "EMERGENCY");
});

test("cash intent extracts the amount", () => {
  const a = interpret("cash three twenty collected");
  assert.equal(a.intent, "RECORD_CASH");
  assert.equal(a.amount, 320);
  const b = interpret("collected 320 rupees");
  assert.equal(b.intent, "RECORD_CASH");
  assert.equal(b.amount, 320);
});

test("isTerseConfirm gates the hands-free cash confirm, script-agnostically", () => {
  // Deliberate standalone yes passes — in any script (browser recogniser returns
  // native text), which the old romanized lexicon wrongly rejected.
  for (const yes of ["yes", "haan", "ok", "ಹೌದು", "ಸರಿ", "हाँ", "ठीक है", "ஆம்", "అవును"]) {
    assert.equal(isTerseConfirm(yes), true, `expected terse: "${yes}"`);
  }
  // A yes-like word buried in chatter to the customer is rejected (>2 words).
  for (const chatter of ["haan theek hai", "हाँ ठीक है भैया", "yes that works for me"]) {
    assert.equal(isTerseConfirm(chatter), false, `expected rejected: "${chatter}"`);
  }
  assert.equal(isTerseConfirm("   "), false); // empty / whitespace never confirms
});

test("read-back context detects yes / no", () => {
  assert.equal(interpret("haan", { awaitingConfirm: true }).isYes, true);
  assert.equal(interpret("nahi cancel", { awaitingConfirm: true }).isNo, true);
});

test("native-script commands map by meaning (Kannada / Hindi / Tamil / Telugu)", () => {
  // The browser recogniser returns native script for a non-English language, so these
  // must match without romanization.
  assert.equal(interpret("ಸ್ವೀಕರಿಸು").intent, "ACCEPT_ORDER");      // Kannada: accept
  assert.equal(interpret("स्वीकार करो").intent, "ACCEPT_ORDER");    // Hindi: accept
  assert.equal(interpret("ಬೇಡ").intent, "REJECT_ORDER");           // Kannada: don't want
  assert.equal(interpret("नहीं चाहिए").intent, "REJECT_ORDER");     // Hindi: don't want
  assert.equal(interpret("ಡೆಲಿವರ್ ಆಯ್ತು").intent, "MARK_DELIVERED"); // Kannada: delivered
  assert.equal(interpret("पैसे मिल गए").intent, "RECORD_CASH");     // Hindi: got the cash
  assert.equal(interpret("ಮುಂದಿನ ಆರ್ಡರ್").intent, "NEXT_ORDER");    // Kannada: next order
});

test("native-script yes/no in a read-back", () => {
  assert.equal(interpret("ಹೌದು", { awaitingConfirm: true }).isYes, true);  // Kannada: yes
  assert.equal(interpret("हाँ", { awaitingConfirm: true }).isYes, true);     // Hindi: yes
  assert.equal(interpret("ಇಲ್ಲ", { awaitingConfirm: true }).isNo, true);    // Kannada: no
});

test("picks the command out of a longer, noisy utterance", () => {
  // "the phrase that matters" inside filler, in both scripts.
  assert.equal(interpret("umm bhaiya yeh wala order le lo please").intent, "ACCEPT_ORDER");
  assert.equal(interpret("ಸ್ವಲ್ಪ ಇರಿ ಸರಿ ಡೆಲಿವರ್ ಆಗಿದೆ").intent, "MARK_DELIVERED");
});

test("unclear speech → UNKNOWN", () => {
  assert.equal(interpret("blah wobble zzz").intent, "UNKNOWN");
});

test("extractAmount: digits and spoken numbers", () => {
  assert.equal(extractAmount("320"), 320);
  assert.equal(extractAmount("three twenty"), 320);
  assert.equal(extractAmount("three hundred twenty"), 320);
  assert.equal(extractAmount("five fifty"), 550);
});

test("read-back handles punctuated yes/no (Sarvam returns punctuation)", () => {
  assert.equal(interpret("Yes.", { awaitingConfirm: true }).isYes, true);
  assert.equal(interpret("Yes, three twenty.", { awaitingConfirm: true }).isYes, true);
  assert.equal(interpret("Haan.", { awaitingConfirm: true }).isYes, true);
  assert.equal(interpret("No.", { awaitingConfirm: true }).isNo, true);
  assert.equal(interpret("Nahi, cancel.", { awaitingConfirm: true }).isNo, true);
  // punctuation must not break amount extraction
  assert.equal(interpret("collected 320 rupees.").amount, 320);
});

test("Kannada accept variants (sikar/sweekar family) → ACCEPT_ORDER", () => {
  for (const p of ["naanu sikar sithene", "nanu rider sikar sithene", "nanige e rider sikar vagithe", "sweekaris maadi"]) {
    assert.equal(interpret(p).intent, "ACCEPT_ORDER", `"${p}" should accept`);
  }
});

test("terseAnswer: a clear no is never read as yes (NO checked first)", () => {
  // Plain yes/no, multiple scripts.
  assert.equal(terseAnswer("no"), "no");
  assert.equal(terseAnswer("No."), "no");
  assert.equal(terseAnswer("nahi"), "no");
  assert.equal(terseAnswer("beda"), "no");
  assert.equal(terseAnswer("ಇಲ್ಲ"), "no");
  assert.equal(terseAnswer("yes"), "yes");
  assert.equal(terseAnswer("haan"), "yes");
  assert.equal(terseAnswer("sari"), "yes");
  // A phrase holding both a yes-ish and no word must resolve to NO.
  assert.equal(terseAnswer("no cancel"), "no");
});

test("terseAnswer: only terse answers (a sentence to the customer is not a yes/no)", () => {
  assert.equal(terseAnswer("no I am near the gate talking"), null); // >3 words
  assert.equal(terseAnswer("tell him yes we are coming"), null);
  assert.equal(terseAnswer(""), null);
  assert.equal(terseAnswer("blah wobble"), null); // no yes/no word
});

test("transliterated English 'accept' in native script → ACCEPT_ORDER", () => {
  // Riders say the English word "accept"; STT writes it in their script. The leading
  // vowel varies (ಅ/ಎ/ಆ) so matching keys on the invariant "ksept" cluster.
  for (const p of [
    "ರೈಡ್ ಅಕ್ಸೆಪ್ಟ್ ಮಾಡಿಪ್ಪ.",       // ride accept maadippa
    "ರೈಡ್ ಅನ್ನು ಎಕ್ಸೆಪ್ಟ್ ಮಾಡಿದ್ದೇನೆ.", // ride annu accept maadiddene
    "ಆಕ್ಸೆಪ್ಟ್ ಮಾಡಿ",                 // aa- variant
    "एक्सेप्ट करो",                    // Hindi transliteration
  ]) {
    assert.equal(interpret(p).intent, "ACCEPT_ORDER", `"${p}" should accept`);
  }
});

test("DEFER: 'not yet / still waiting' never fires a command (beats the keyword)", () => {
  for (const p of [
    "not yet waiting for pickup",   // the word "pickup" must NOT win
    "pickup not done yet",
    "ಇನ್ನೂ ಆಗಿಲ್ಲ ಪಿಕಪ್",
    "wait one minute",
    "haven't collected the cash yet",
  ]) {
    const r = interpret(p);
    assert.equal(r.isDefer, true, `"${p}" should defer`);
    assert.notEqual(r.intent, "MARK_PICKED_UP");
    assert.notEqual(r.intent, "RECORD_CASH");
  }
});

test("DEFER in a read-back is a wait, not yes/no", () => {
  const r = interpret("no not yet, still waiting", { awaitingConfirm: true });
  assert.equal(r.isDefer, true);
  assert.notEqual(r.isYes, true);
});

test("decline / cancel the offer — bare and transliterated forms", () => {
  assert.equal(interpret("cancel").intent, "CANCEL_RIDE");
  assert.equal(interpret("cancel maadi").intent, "CANCEL_RIDE");
  for (const p of ["decline", "reject", "beda", "mat karo", "ರಿಜೆಕ್ಟ್ ಮಾಡಿ", "not interested"]) {
    assert.equal(interpret(p).intent, "REJECT_ORDER", `"${p}" should reject`);
  }
});
