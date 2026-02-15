import assert from "node:assert/strict";
import test from "node:test";
import { POST as compareStream } from "@/app/api/v1/arena/compare/stream/route";
import { resetStoreForTests } from "@/lib/server-store";

function ndjson(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      lines.forEach((line) => controller.enqueue(encoder.encode(`${line}\n`)));
      controller.close();
    },
  });
}

function parseSse(text: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames = text.split("\n\n");
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];

  for (const frame of frames) {
    if (frame.startsWith(":")) continue;
    const event = frame.split("\n").find((line) => line.startsWith("event: "))?.replace("event: ", "").trim();
    const data = frame.split("\n").find((line) => line.startsWith("data: "))?.replace("data: ", "");
    if (!event || !data) continue;
    events.push({ event, data: JSON.parse(data) as Record<string, unknown> });
  }

  return events;
}

function compareRequest(contenders: Array<{ id: string; model: string; personaId: string }>): Request {
  return new Request("http://local/api/v1/arena/compare/stream", {
    method: "POST",
    headers: { "content-type": "application/json", "x-user-id": "user-a" },
    body: JSON.stringify({
      mode: "compare",
      message: "Summarize the plan",
      contenders,
      privacyMode: "standard",
    }),
  });
}

test("compare endpoint streams token events for 2 lanes", async () => {
  await resetStoreForTests();

  const realFetch = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "model-a" }, { name: "model-b" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
    if (body.model === "model-a") {
      return new Response(ndjson([JSON.stringify({ message: { content: "A1 " } }), JSON.stringify({ message: { content: "A2" } }), JSON.stringify({ done: true })]), { status: 200 });
    }

    return new Response(ndjson([JSON.stringify({ message: { content: "B1 " } }), JSON.stringify({ message: { content: "B2" } }), JSON.stringify({ done: true })]), { status: 200 });
  }) as typeof fetch;

  try {
    const response = await compareStream(compareRequest([
      { id: "lane-1", model: "model-a", personaId: "concise" },
      { id: "lane-2", model: "model-b", personaId: "teacher" },
    ]));

    const events = parseSse(await response.text());
    assert.ok(events.some((event) => event.event === "token" && event.data.laneId === "lane-1"));
    assert.ok(events.some((event) => event.event === "token" && event.data.laneId === "lane-2"));
    assert.ok(events.some((event) => event.event === "done" && event.data.laneId === "lane-1"));
    assert.ok(events.some((event) => event.event === "done" && event.data.laneId === "lane-2"));
  } finally {
    global.fetch = realFetch;
  }
});

test("if one lane errors, other lane still completes", async () => {
  await resetStoreForTests();

  const realFetch = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "good-model" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
    if (body.model === "good-model") {
      return new Response(ndjson([JSON.stringify({ message: { content: "ok" } }), JSON.stringify({ done: true })]), { status: 200 });
    }

    throw new Error("unexpected model");
  }) as typeof fetch;

  try {
    const response = await compareStream(compareRequest([
      { id: "lane-1", model: "missing-model", personaId: "concise" },
      { id: "lane-2", model: "good-model", personaId: "teacher" },
    ]));

    const events = parseSse(await response.text());
    assert.ok(events.some((event) => event.event === "error" && event.data.laneId === "lane-1"));
    assert.ok(events.some((event) => event.event === "done" && event.data.laneId === "lane-2" && event.data.ok === true));
  } finally {
    global.fetch = realFetch;
  }
});

test("persona system prompt is applied per lane", async () => {
  await resetStoreForTests();

  const seenSystem: string[] = [];
  const realFetch = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "model-a" }, { name: "model-b" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const body = JSON.parse(String(init?.body || "{}")) as { messages?: Array<{ role: string; content: string }> };
    seenSystem.push(body.messages?.[0]?.content || "");

    return new Response(ndjson([JSON.stringify({ message: { content: "ok" } }), JSON.stringify({ done: true })]), { status: 200 });
  }) as typeof fetch;

  try {
    await compareStream(compareRequest([
      { id: "lane-1", model: "model-a", personaId: "concise" },
      { id: "lane-2", model: "model-b", personaId: "teacher" },
    ]));

    assert.equal(seenSystem.length, 2);
    assert.ok(seenSystem.some((prompt) => prompt.toLowerCase().includes("short")));
    assert.ok(seenSystem.some((prompt) => prompt.toLowerCase().includes("explain")));
  } finally {
    global.fetch = realFetch;
  }
});

test("unknown model is rejected with actionable message", async () => {
  await resetStoreForTests();

  const realFetch = global.fetch;
  global.fetch = (async (_input: RequestInfo | URL): Promise<Response> => {
    return new Response(JSON.stringify({ models: [{ name: "only-this-model" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const response = await compareStream(compareRequest([
      { id: "lane-1", model: "missing-one", personaId: "concise" },
      { id: "lane-2", model: "only-this-model", personaId: "teacher" },
    ]));

    const events = parseSse(await response.text());
    const missingError = events.find((event) => event.event === "error" && event.data.laneId === "lane-1");
    assert.ok(missingError);
    assert.ok(String(missingError?.data.message).includes("ollama pull missing-one"));
  } finally {
    global.fetch = realFetch;
  }
});
