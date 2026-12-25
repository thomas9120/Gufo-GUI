import { text } from "./i18n.js";

export const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name="gufo-token"]').content;
const requestLimits = JSON.parse(document.querySelector('meta[name="gufo-request-limits"]').content);

export async function api(path, body) {
  return (await apiWithHeaders(path, body)).data;
}

export async function apiWithHeaders(path, body) {
  const serialized = JSON.stringify(body);
  const limit = requestLimits[path];
  // Check the exact compact UTF-8 payload before Waitress can reject a large upload.
  if (limit && serialized && new Blob([serialized]).size > limit.bytes) {
    throw Object.assign(new Error(limit.message), { status: 413 });
  }
  const response = await fetch(`/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "X-Gufo-Token": token, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: serialized }),
  });
  // Errors from the HTTP server itself, such as an oversized body, are plain text.
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const template = typeof result?.template === "string" ? result.template : null;
    const params = result?.params && typeof result.params === "object" && !Array.isArray(result.params)
      ? result.params
      : null;
    const error = new Error(result?.error || `Request failed (${response.status})`);
    error.status = response.status;
    if (template) {
      error.i18nKey = template;
      error.i18nValues = params || {};
    } else if (!result?.error) {
      error.i18nKey = "Request failed ({status})";
      error.i18nValues = { status: response.status };
    }
    throw error;
  }
  return { data: result, headers: response.headers };
}

export function notice(message, success = false, values = {}) {
  text($("notice"), message, values);
  $("notice").className = `notice${success ? " success" : ""}`;
  $("notice").hidden = !message;
  // Start and Stop sit below the fold; errors must not appear off-screen.
  if (message && !success) $("notice").scrollIntoView?.({ block: "nearest" });
}
