// Tests /api/generate-quiz with a mocked Gemini endpoint. Run with: npm run test:logic
import { readFileSync } from "node:fs";
import { POST } from "@/app/api/generate-quiz/route";

let passed = 0;
let failed = 0;
const eq = (name: string, got: unknown, expected: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n   got      ${JSON.stringify(got)}\n   expected ${JSON.stringify(expected)}`}`);
};

const KEY = "AIzaSyFAKE_KEY_FOR_TESTS_0123456789abcd";
const LONG = "The water cycle describes how water evaporates, condenses into clouds and falls as rain. ".repeat(4);

const goodQuestions = Array.from({ length: 5 }, (_, i) => ({
  question: `Question ${i + 1}?`,
  options: ["w", "x", "y", "z"],
  correctIndex: i % 4,
  explanation: "because",
}));

type Mock = { status: number; body: unknown; delayMs?: number };
const realFetch = globalThis.fetch;
let calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
function mockGemini(m: Mock | Mock[]) {
  calls = [];
  const queue = Array.isArray(m) ? m : [m];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: String(init?.body ?? ""),
    });
    const cur = queue[Math.min(calls.length - 1, queue.length - 1)];
    if (cur.delayMs) {
      await new Promise((r, rej) => {
        const t = setTimeout(r, cur.delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          const e = new Error("aborted");
          e.name = "AbortError";
          rej(e);
        });
      });
    }
    return new Response(JSON.stringify(cur.body), { status: cur.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}
const geminiOk = (payload: unknown) => ({
  status: 200,
  body: { candidates: [{ content: { parts: [{ text: typeof payload === "string" ? payload : JSON.stringify(payload) }] } }] },
});

function req(fields: Record<string, string | File>, key: string | null = KEY) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  const headers: Record<string, string> = {};
  if (key !== null) headers["x-gemini-api-key"] = key;
  return new Request("http://localhost/api/generate-quiz", { method: "POST", headers, body: fd });
}
async function call(r: Request) {
  const res = await POST(r);
  const json = (await res.json()) as { questions?: unknown[]; error?: string; code?: string };
  return { status: res.status, ...json };
}

async function main() {
  delete process.env.GEMINI_API_KEY;

  // success with pasted text
  mockGemini(geminiOk(goodQuestions));
  let r = await call(req({ text: LONG, count: "5" }));
  eq("success: 200 and 5 questions", [r.status, r.questions?.length], [200, 5]);
  eq("success: ids normalized", (r.questions as Array<{ id: number }>)[4].id, 5);
  eq("key is sent only in the x-goog-api-key header", [calls[0].headers["x-goog-api-key"], calls[0].url.includes(KEY), calls[0].body.includes(KEY)], [KEY, false, false]);
  eq("uses a gemini-3.x model by default", /models\/gemini-3/.test(calls[0].url), true);
  eq("prompt asks for the requested count", /exactly 5 questions/.test(calls[0].body), true);

  eq("asks Gemini for LOW thinking (default high is too slow)", /"thinkingLevel":"low"/.test(calls[0].body), true);
  eq("text sent to the model is capped (fast answers)", calls[0].body.length < 20_000, true);

  // model rejects thinkingConfig => retried once without it
  mockGemini([
    { status: 400, body: { error: { status: "INVALID_ARGUMENT", message: "Thinking level is not supported for this model" } } },
    geminiOk(goodQuestions),
  ]);
  r = await call(req({ text: LONG, count: "5" }));
  eq("400 about thinking => retry without thinkingConfig succeeds", [r.status, r.questions?.length, calls.length, calls[1] ? /thinkingConfig/.test(calls[1].body) : null], [200, 5, 2, false]);

  // a wrong key must NOT be retried
  mockGemini({ status: 400, body: { error: { status: "INVALID_ARGUMENT", message: "API key not valid. thinking" } } });
  r = await call(req({ text: LONG }));
  eq("invalid key is not retried", [r.status, calls.length], [401, 1]);

  // big text is truncated before it is sent
  mockGemini(geminiOk(goodQuestions));
  r = await call(req({ text: "Linked lists and stacks are data structures. ".repeat(3000), count: "5" }));
  eq("100k+ chars of input are truncated to <= ~16k in the prompt", [r.status, calls[0].body.length < 20_000], [200, true]);

  // fenced JSON still parses
  mockGemini(geminiOk("```json\n" + JSON.stringify(goodQuestions) + "\n```"));
  r = await call(req({ text: LONG, count: "5" }));
  eq("code-fenced JSON accepted", [r.status, r.questions?.length], [200, 5]);

  // txt upload
  mockGemini(geminiOk(goodQuestions));
  r = await call(req({ file: new File([LONG], "notes.txt", { type: "text/plain" }), count: "10" }));
  eq("txt upload works", [r.status, /water cycle/.test(calls[0].body)], [200, true]);

  // pdf upload (generated by LibreOffice from the PRD)
  try {
    const pdf = readFileSync("/tmp/sample.pdf");
    mockGemini(geminiOk(goodQuestions));
    r = await call(req({ file: new File([pdf], "doc.pdf", { type: "application/pdf" }), count: "5" }));
    eq("pdf upload: text extracted and sent to the model", [r.status, /Edutrain/i.test(calls[0].body)], [200, true]);
  } catch {
    console.log("SKIP  pdf test (no /tmp/sample.pdf)");
  }

  // validation errors (Gemini must NOT be called)
  mockGemini(geminiOk(goodQuestions));
  r = await call(req({ text: LONG }, null));
  eq("no key and no env key => 400 MISSING_API_KEY", [r.status, r.code, calls.length], [400, "MISSING_API_KEY", 0]);
  r = await call(req({ text: LONG }, "short"));
  eq("malformed key => 401", [r.status, r.code, calls.length], [401, "INVALID_API_KEY", 0]);
  r = await call(req({ file: new File([new Uint8Array(2 * 1024 * 1024 + 1)], "big.txt") }));
  eq("file > 2 MB => 413", [r.status, r.code, calls.length], [413, "FILE_TOO_LARGE", 0]);
  r = await call(req({ file: new File(["hello"], "notes.docx") }));
  eq("wrong extension => 415", [r.status, r.code], [415, "UNSUPPORTED_FILE"]);
  r = await call(req({ file: new File(["not really a pdf"], "fake.pdf") }));
  eq("fake pdf => 415", [r.status, r.code], [415, "UNSUPPORTED_FILE"]);
  r = await call(req({ text: "too short" }));
  eq("too little text => 422", [r.status, r.code, calls.length], [422, "NO_TEXT", 0]);
  const notForm = await POST(new Request("http://localhost/x", { method: "POST", headers: { "x-gemini-api-key": KEY }, body: "plain" }));
  eq("non-form body => 400", notForm.status, 400);

  // env fallback key
  process.env.GEMINI_API_KEY = "ENV_KEY_0123456789_ABCDEFGHIJ";
  mockGemini(geminiOk(goodQuestions));
  r = await call(req({ text: LONG, count: "5" }, null));
  eq("server env key used when no user key", [r.status, calls[0].headers["x-goog-api-key"]], [200, "ENV_KEY_0123456789_ABCDEFGHIJ"]);
  delete process.env.GEMINI_API_KEY;

  // upstream errors
  mockGemini({ status: 400, body: { error: { status: "INVALID_ARGUMENT", message: "API key not valid. Please pass a valid API key." } } });
  r = await call(req({ text: LONG }));
  eq("Gemini invalid key => 401", [r.status, r.code], [401, "INVALID_API_KEY"]);
  mockGemini({ status: 429, body: { error: { status: "RESOURCE_EXHAUSTED", message: "quota" } } });
  r = await call(req({ text: LONG }));
  eq("Gemini quota => 429", [r.status, r.code], [429, "QUOTA"]);
  mockGemini({ status: 404, body: { error: { status: "NOT_FOUND", message: "model gone" } } });
  r = await call(req({ text: LONG }));
  eq("Gemini model gone => MODEL_UNAVAILABLE", [r.status, r.code], [502, "MODEL_UNAVAILABLE"]);
  mockGemini({ status: 500, body: {} });
  r = await call(req({ text: LONG }));
  eq("Gemini 500 => 502 UPSTREAM", [r.status, r.code], [502, "UPSTREAM"]);
  mockGemini(geminiOk("this is not json"));
  r = await call(req({ text: LONG }));
  eq("non-JSON model output => BAD_AI_OUTPUT", [r.status, r.code], [502, "BAD_AI_OUTPUT"]);
  mockGemini(geminiOk([{ question: "only one", options: ["a", "b", "c", "d"], correctIndex: 0, explanation: "x" }]));
  r = await call(req({ text: LONG }));
  eq("fewer than 3 valid questions => BAD_AI_OUTPUT", [r.status, r.code], [502, "BAD_AI_OUTPUT"]);
  mockGemini(geminiOk([...goodQuestions, { question: "broken", options: ["a"], correctIndex: 9 }]));
  r = await call(req({ text: LONG, count: "5" }));
  eq("invalid items are dropped, valid ones kept", [r.status, r.questions?.length], [200, 5]);

  // network failure
  globalThis.fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  r = await call(req({ text: LONG }));
  eq("network failure => 502 NETWORK", [r.status, r.code], [502, "NETWORK"]);

  // the API key must never appear in a response body or in console output
  const logged: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origWarn = console.warn;
  console.log = (...a: unknown[]) => void logged.push(a.join(" "));
  console.error = (...a: unknown[]) => void logged.push(a.join(" "));
  console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
  mockGemini({ status: 400, body: { error: { message: "API key not valid" } } });
  const res = await POST(req({ text: LONG }));
  const text = await res.text();
  console.log = origLog;
  console.error = origErr;
  console.warn = origWarn;
  eq("API key never echoed in responses or logs", [text.includes(KEY), logged.some((l) => l.includes(KEY))], [false, false]);

  globalThis.fetch = realFetch;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
void main();
