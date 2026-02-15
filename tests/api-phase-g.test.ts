import assert from "node:assert/strict";
import test from "node:test";
import { POST as chatStream } from "@/app/api/v1/chat/stream/route";
import { PATCH as patchProfile } from "@/app/api/v1/settings/profile/route";
import { GET as ollamaModels } from "@/app/api/v1/providers/ollama/models/route";
import { resetStoreForTests } from "@/lib/server-store";

function parseSse(text: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames = text.split("\n\n");
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];

  for (const frame of frames) {
    const eventLine = frame.split("\n").find((line) => line.startsWith("event: "));
    const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
    if (!eventLine || !dataLine) continue;

    events.push({
      event: eventLine.replace("event: ", "").trim(),
      data: JSON.parse(dataLine.replace("data: ", "")) as Record<string, unknown>,
    });
  }

  return events;
}

function ndjsonStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      lines.forEach((line) => controller.enqueue(encoder.encode(`${line}\n`)));
      controller.close();
    },
  });
}

test("/providers/ollama/models returns models when reachable", async () => {
  await resetStoreForTests();

  const realFetch = global.fetch;
  global.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    assert.equal(url, "http://localhost:11434/api/tags");
    return new Response(
      JSON.stringify({
        models: [{ name: "llama3.2:3b", size: 1, modified_at: "2026-01-01T00:00:00Z" }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const response = await ollamaModels(
      new Request("http://local/api/v1/providers/ollama/models", {
        method: "GET",
        headers: { "x-user-id": "user-a" },
      }),
    );

    assert.equal(response.status, 200);
    const payload = (await response.json()) as { models: Array<{ name: string }> };
    assert.equal(payload.models[0].name, "llama3.2:3b");
  } finally {
    global.fetch = realFetch;
  }
});

test("/chat/stream emits token events when Ollama NDJSON chunks arrive", async () => {
  await resetStoreForTests();

  const realFetch = global.fetch;
  let call = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    call += 1;
    const url = String(input);

    if (url.endsWith("/api/tags")) {
      return new Response(
        JSON.stringify({ models: [{ name: "llama3.1:8b" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    assert.equal(url, "http://localhost:11434/api/chat");
    assert.equal(init?.method, "POST");

    return new Response(
      ndjsonStream([
        JSON.stringify({ message: { content: "Grass " }, done: false }),
        JSON.stringify({ message: { content: "is green." }, done: false }),
        JSON.stringify({ done: true }),
      ]),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const response = await chatStream(
      new Request("http://local/api/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "x-user-id": "user-a" },
        body: JSON.stringify({ message: "what color is grass" }),
      }),
    );

    const events = parseSse(await response.text());
    assert.ok(events.some((event) => event.event === "token"));
    assert.ok(events.some((event) => event.event === "done" && event.data.ok === true));
    assert.ok(events.some((event) => event.event === "final" && String(event.data.final).includes("green")));
    assert.ok(call >= 2);
  } finally {
    global.fetch = realFetch;
  }
});

test("/chat/stream emits model missing error when selected model is absent", async () => {
  await resetStoreForTests();

  const realFetch = global.fetch;
  global.fetch = (async (_input: RequestInfo | URL): Promise<Response> => {
    return new Response(JSON.stringify({ models: [{ name: "phi3:mini" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const response = await chatStream(
      new Request("http://local/api/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "x-user-id": "user-a" },
        body: JSON.stringify({ message: "test", model: "llama3.1:8b" }),
      }),
    );

    const events = parseSse(await response.text());
    assert.ok(events.some((event) => event.event === "error" && event.data.code === "MODEL_NOT_FOUND"));
    assert.ok(events.some((event) => event.event === "done" && event.data.ok === false));
  } finally {
    global.fetch = realFetch;
  }
});

test("tenant isolation: selected model and baseUrl come from authenticated user settings", async () => {
  await resetStoreForTests();

  await patchProfile(
    new Request("http://local/api/v1/settings/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-user-id": "user-a" },
      body: JSON.stringify({ default_model: "model-a", ollama_base_url: "http://host-a:11434" }),
    }),
  );

  await patchProfile(
    new Request("http://local/api/v1/settings/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-user-id": "user-b" },
      body: JSON.stringify({ default_model: "model-b", ollama_base_url: "http://host-b:11434" }),
    }),
  );

  const seen: string[] = [];
  const realFetch = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    seen.push(url);

    if (url === "http://host-a:11434/api/tags") {
      return new Response(JSON.stringify({ models: [{ name: "model-a" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url === "http://host-a:11434/api/chat") {
      const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
      assert.equal(body.model, "model-a");
      return new Response(ndjsonStream([JSON.stringify({ message: { content: "ok" } }), JSON.stringify({ done: true })]), { status: 200 });
    }

    throw new Error(`unexpected url ${url}`);
  }) as typeof fetch;

  try {
    const response = await chatStream(
      new Request("http://local/api/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "x-user-id": "user-a" },
        body: JSON.stringify({ message: "tenant test" }),
      }),
    );

    const events = parseSse(await response.text());
    assert.ok(events.some((event) => event.event === "done" && event.data.ok === true));
    assert.ok(seen.includes("http://host-a:11434/api/tags"));
    assert.ok(!seen.includes("http://host-b:11434/api/tags"));
  } finally {
    global.fetch = realFetch;
  }
});
