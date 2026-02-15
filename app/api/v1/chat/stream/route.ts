import { NextResponse } from "next/server";
import { getRequestIp, requireUserId } from "@/lib/auth";
import {
  checkAndConsumeLimits,
  getOllamaConfig,
  getOllamaModels,
  getUserSettings,
  persistChatRun,
  resolveProvider,
} from "@/lib/server-store";
import { Provider } from "@/lib/types";

export const runtime = "nodejs";

function toProviderPreference(raw: string | undefined): "auto" | Provider {
  if (raw === "ollama" || raw === "openai" || raw === "anthropic" || raw === "huggingface") {
    return raw;
  }

  return "auto";
}

function toSseEvent(eventName: string, payload: Record<string, unknown>): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function logStream(stage: string, payload: Record<string, unknown>): void {
  console.log(
    JSON.stringify({
      scope: "chat_stream",
      stage,
      at: new Date().toISOString(),
      ...payload,
    }),
  );
}

function errorCodeFromStatus(status: number, snippet: string): string {
  if (status === 404 && snippet.toLowerCase().includes("model")) return "MODEL_NOT_FOUND";
  if (status === 404) return "OLLAMA_UNREACHABLE";
  if (status === 408) return "OLLAMA_TIMEOUT";
  if (status >= 500) return "OLLAMA_UPSTREAM_ERROR";
  return "OLLAMA_REQUEST_FAILED";
}

export async function POST(request: Request): Promise<Response> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const payload = (await request.json()) as {
    conversation_id?: string;
    message?: string;
    provider_preference?: string;
    model?: string;
  };

  const message = payload.message?.trim();
  if (!message) {
    return NextResponse.json({ error: "message is required" }, { status: 400 });
  }

  const ip = getRequestIp(request);
  const limit = await checkAndConsumeLimits(auth.userId, ip);
  if (!limit.allowed) {
    return NextResponse.json({ error: limit.error }, { status: 429 });
  }

  const preference = toProviderPreference(payload.provider_preference);
  const settings = await getUserSettings(auth.userId);
  const routed = await resolveProvider(auth.userId, preference);
  const ollamaConfig = await getOllamaConfig(auth.userId);
  const selectedModel = payload.model || settings.default_model;

  const encoder = new TextEncoder();
  const startTime = Date.now();

  logStream("incoming", {
    userId: auth.userId,
    sessionId: payload.conversation_id || "new",
    provider: routed.provider,
    requestedModel: selectedModel,
    privacyMode: settings.privacy_mode,
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: Record<string, unknown>): void => {
        controller.enqueue(encoder.encode(toSseEvent(event, data)));
      };

      const finish = (ok: boolean): void => {
        send("done", { ok });
        controller.close();
      };

      const emitError = (code: string, messageText: string): void => {
        send("trace", { type: "error", ms: Date.now() - startTime, message: `${code}: ${messageText}` });
        send("error", { code, message: messageText });
        logStream("error", { userId: auth.userId, code, message: messageText });
        finish(false);
      };

      if (settings.privacy_mode === "local_only" && preference !== "auto" && preference !== "ollama") {
        emitError("PRIVACY_MODE_BLOCK", "local_only mode blocks cloud provider selection");
        return;
      }

      if (routed.provider !== "ollama") {
        emitError("UNSUPPORTED_PROVIDER", `Provider ${routed.provider} is not wired in this runtime.`);
        return;
      }

      let installedModels: Array<{ name: string }> = [];
      try {
        installedModels = await getOllamaModels(auth.userId);
      } catch (error) {
        emitError("OLLAMA_UNREACHABLE", error instanceof Error ? error.message : "Unable to reach Ollama model tags endpoint.");
        return;
      }

      if (!installedModels.some((item) => item.name === selectedModel)) {
        emitError(
          "MODEL_NOT_FOUND",
          `Model '${selectedModel}' is not installed. Install with: ollama pull ${selectedModel}`,
        );
        return;
      }

      send("trace", { type: "policy_check", ms: 6, message: "Policy validated and provider routing resolved." });
      send("trace", { type: "routing", ms: 11, message: `Using provider=ollama model=${selectedModel}` });

      const upstreamUrl = `${ollamaConfig.baseUrl}/api/chat`;
      const controllerAbort = new AbortController();
      const timeout = setTimeout(() => controllerAbort.abort(), 120000);

      logStream("ollama_request", {
        userId: auth.userId,
        url: upstreamUrl,
        endpoint: "/api/chat",
        stream: true,
        model: selectedModel,
      });

      let upstream: Response;
      try {
        upstream = await fetch(upstreamUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: selectedModel,
            messages: [{ role: "user", content: message }],
            stream: true,
          }),
          signal: controllerAbort.signal,
        });
      } catch (error) {
        clearTimeout(timeout);
        emitError("OLLAMA_UNREACHABLE", error instanceof Error ? error.message : "Failed to contact Ollama host.");
        return;
      }

      if (!upstream.ok || !upstream.body) {
        clearTimeout(timeout);
        const snippet = (await upstream.text()).slice(0, 260);
        emitError(errorCodeFromStatus(upstream.status, snippet), snippet || `Ollama returned ${upstream.status}`);
        return;
      }

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let reply = "";
      let tokenCount = 0;
      let sawFirstChunk = false;

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;

            let parsed: { message?: { content?: string }; done?: boolean; error?: string };
            try {
              parsed = JSON.parse(line) as { message?: { content?: string }; done?: boolean; error?: string };
            } catch {
              continue;
            }

            if (!sawFirstChunk) {
              sawFirstChunk = true;
              logStream("first_chunk", { userId: auth.userId, model: selectedModel });
            }

            if (parsed.error) {
              emitError("OLLAMA_STREAM_ERROR", parsed.error);
              return;
            }

            const token = parsed.message?.content || "";
            if (token) {
              reply += token;
              tokenCount += 1;
              send("token", { text: token });
            }

            if (parsed.done) {
              break;
            }
          }
        }
      } catch (error) {
        clearTimeout(timeout);
        emitError("OLLAMA_STREAM_ABORTED", error instanceof Error ? error.message : "Ollama stream aborted");
        return;
      }

      clearTimeout(timeout);

      if (!reply.trim()) {
        emitError("NO_REPLY_TOKENS", "No reply tokens received from Ollama.");
        return;
      }

      const latencyMs = Date.now() - startTime;
      const persisted = await persistChatRun({
        userId: auth.userId,
        conversationId: payload.conversation_id,
        message,
        model: selectedModel,
        provider: "ollama",
        latencyMs,
        assistantReply: reply,
      });

      send("trace", {
        type: "generation",
        ms: latencyMs,
        message: `Generated tokens=${tokenCount} provider=ollama model=${selectedModel}`,
      });

      send("usage", {
        tokens_in: persisted.conversation.tokens_in,
        tokens_out: persisted.conversation.tokens_out,
        latency_ms: persisted.conversation.latency_ms,
      });

      send("final", {
        conversation_id: persisted.conversation.id,
        assistant_message_id: persisted.assistantMessageId,
        final: reply,
        provider_used: "ollama",
        model_used: selectedModel,
        quality_delta: reply.length > 90 ? 2 : 1,
      });

      logStream("completed", {
        userId: auth.userId,
        model: selectedModel,
        durationMs: latencyMs,
        tokensForwarded: tokenCount,
      });

      finish(true);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
