// Describes, without exposing full addresses, why a direct link did or didn't work.

function describeCandidate(line) {
  const parts = line.split(" ");
  const address = parts[4] || "";
  const type = parts[7];
  if (type !== "host") return "public address";
  if (address.endsWith(".local")) return "hidden address";
  if (address.includes(":")) return "IPv6 address";
  return address.replace(/\.\d+$/, ".x");
}

function describeCandidates(lines) {
  return [...new Set(lines.filter(Boolean).map(describeCandidate))].join(" + ") || "no address";
}

// Totals the connectivity checks over every address pair the browser tried.
export async function countChecks(pc) {
  const totals = { pairs: 0, sent: 0, answered: 0, received: 0 };
  (await pc.getStats()).forEach((stat) => {
    if (stat.type !== "candidate-pair") return;
    totals.pairs += 1;
    totals.sent += stat.requestsSent || 0;
    totals.answered += stat.responsesReceived || 0;
    totals.received += stat.requestsReceived || 0;
  });
  return totals;
}

export function formatLanReport({ local, remote, checks }) {
  const counts = checks
    ? `${checks.pairs} routes tried, ${checks.sent} checks sent, ` +
      `${checks.answered} answered, ${checks.received} received`
    : "no check data";
  return (
    `LAN failed. This device: ${describeCandidates(local)}. ` +
    `Other device: ${describeCandidates(remote)}. ${counts}.`
  );
}
