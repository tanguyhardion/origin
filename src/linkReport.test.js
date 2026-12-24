import test from "node:test";
import assert from "node:assert/strict";
import { countChecks, formatLanReport } from "./linkReport.js";

const candidate = (address, type = "host") =>
  `candidate:1 1 udp 2113937151 ${address} 5000 typ ${type} generation 0`;

test("the LAN report names address kinds without full addresses", () => {
  const text = formatLanReport({
    local: [candidate("192.168.1.23"), candidate("fe80::1"), ""],
    remote: [candidate("abc.local"), candidate("abc.local")],
    checks: { pairs: 1, sent: 9, answered: 0, received: 2 },
  });
  assert.equal(
    text,
    "LAN failed. This device: 192.168.1.x + IPv6 address. Other device: hidden address. " +
      "1 routes tried, 9 checks sent, 0 answered, 2 received."
  );
});

test("the LAN report copes with missing data", () => {
  assert.equal(
    formatLanReport({ local: [], remote: [], checks: null }),
    "LAN failed. This device: no address. Other device: no address. no check data."
  );
});

test("countChecks adds up every candidate pair", async () => {
  const pc = {
    getStats: async () =>
      new Map([
        ["a", { type: "candidate-pair", requestsSent: 2, responsesReceived: 1, requestsReceived: 3 }],
        ["b", { type: "candidate-pair", requestsSent: 4 }],
        ["c", { type: "transport" }],
      ]),
  };
  assert.deepEqual(await countChecks(pc), { pairs: 2, sent: 6, answered: 1, received: 3 });
});
