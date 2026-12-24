import { normalizeServerUrl } from "./utils.js";

// 32 characters, without the easily confused 0/O and 1/I.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 10;

export function generateTransferCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join("");
}

// ABCDE-FGHJK: easier to read out and type.
export function formatTransferCode(code) {
  return code.replace(/^(.{5})(?=.)/, "$1-");
}

function normalizeCode(value) {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// The code sits in the fragment, which browsers never send to the web host.
export function transferLink(code, pageUrl = window.location.href) {
  const url = new URL(pageUrl);
  url.search = "";
  url.hash = `code=${code}`;
  return url.href;
}

export function codeFromLink(link) {
  const match = /#code=([^&\s]+)/i.exec(link);
  return match ? normalizeCode(match[1]) : "";
}

// Accepts a link, a typed code, or the JSON that older versions put in the QR code.
export function parseTransferPayload(value) {
  const text = value.trim();
  if (/^https?:\/\//i.test(text)) {
    return { code: codeFromLink(text), serverUrl: "" };
  }

  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.code === "string") {
      return {
        code: normalizeCode(parsed.code),
        serverUrl: typeof parsed.serverUrl === "string" ? normalizeServerUrl(parsed.serverUrl) : "",
      };
    }
  } catch {
    // fallback to plain code
  }

  return { code: normalizeCode(text), serverUrl: "" };
}
