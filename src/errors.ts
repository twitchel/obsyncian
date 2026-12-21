// src/errors.ts

// Text of an error that is safe to log or show. Known secrets, URL userinfo,
// Authorization values and setup codes are replaced; the raw error can carry a credential.
export function scrubError(e: unknown, secrets: string[]): string {
  let text: string;
  if (e instanceof Error) text = e.message;
  else if (typeof e === "string") text = e;
  else if (e && typeof e === "object") {
    const status = (e as { status?: unknown }).status;
    text = typeof status === "number" ? `HTTP ${status}` : "error object";
  } else return "unknown error";

  for (const s of secrets) if (s) text = text.split(s).join("[redacted]");
  return text
    .replace(/(\w+:\/\/)[^/\s@]*@/g, "$1[redacted]@")
    .replace(/\b(Basic|Bearer)\s+[^\s,;"']+/gi, "$1 [redacted]")
    .replace(/\bvvs_[a-z2-7]+/g, "vvs_[redacted]");
}
