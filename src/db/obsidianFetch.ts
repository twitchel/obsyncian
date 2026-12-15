// src/db/obsidianFetch.ts
import { requestUrl, RequestUrlParam } from "obsidian";

export async function obsidianFetch(
  input: string | Request,
  init?: RequestInit
): Promise<Response> {
  const url = typeof input === "string" ? input : input.url;
  const method = (init?.method ?? "GET").toUpperCase();

  const headers: Record<string, string> = {};
  if (init?.headers) {
    new Headers(init.headers as HeadersInit).forEach((value, key) => {
      headers[key] = value;
    });
  }

  const param: RequestUrlParam = {
    url,
    method,
    headers,
    body: (init?.body as string | ArrayBuffer | undefined) ?? undefined,
    throw: false,
  };

  const res = await requestUrl(param);
  return new Response(res.arrayBuffer, {
    status: res.status,
    headers: res.headers,
  });
}
