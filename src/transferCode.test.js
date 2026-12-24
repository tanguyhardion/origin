import test from "node:test";
import assert from "node:assert/strict";
import {
  codeFromLink,
  formatTransferCode,
  generateTransferCode,
  parseTransferPayload,
  transferLink,
} from "./transferCode.js";

test("codes are ten unambiguous characters", () => {
  assert.match(generateTransferCode(), /^[A-HJ-NP-Z2-9]{10}$/);
});

test("links carry the code and drop the page's own query", () => {
  const link = transferLink("ABCDEFGHJK", "https://example.com/origin/?x=1#old");
  assert.equal(link, "https://example.com/origin/#code=ABCDEFGHJK");
  assert.equal(codeFromLink(link), "ABCDEFGHJK");
  assert.equal(parseTransferPayload(link).code, "ABCDEFGHJK");
});

test("typed codes ignore case, spaces and dashes", () => {
  assert.equal(formatTransferCode("ABCDEFGHJK"), "ABCDE-FGHJK");
  assert.equal(parseTransferPayload(" abcde-fghjk ").code, "ABCDEFGHJK");
});

test("other links have no code, and old QR payloads still work", () => {
  assert.equal(parseTransferPayload("https://example.com/").code, "");
  assert.deepEqual(parseTransferPayload('{"code":"DDA9B16A","serverUrl":"ws://x"}'), {
    code: "DDA9B16A",
    serverUrl: "ws://x",
  });
});
