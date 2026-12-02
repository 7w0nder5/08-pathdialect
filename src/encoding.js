import { PathDialectError, ERROR_MESSAGES } from "./errors.js";

export function decodeUtf8Name(bytes) {
  try {
    return new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
  } catch {
    throw new PathDialectError(ERROR_MESSAGES.inputEncoding);
  }
}

export function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}
