import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getRequestIp, requireUserId } from "@/lib/auth";
import { getPersona } from "@/lib/personas";
import { checkAndConsumeLimits, getOllamaConfig, getOllamaModels, getUserSettings } from "@/lib/server-store";

export const runtime = "nodejs";

interface CompareContender {
  id: string;
  model: string;
  personaId: string;
}

interface ComparePayload {
  message: string;
  mode: "single" | "compare";
  contenders: CompareContender[];
  privacyMode?: "standard" | "local_only";
}

function toSse(event: string, payload: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function logCompare(stage: string, payload: Record<string, unknown>): void {
  console.log(
    JSON.stringify({
      scope: "arena_compare",
      stage,
      at: new Date().toISOString(),
      ...payload,
    }),
  );
}

function mapError(code: string): { code: string; message: string } {
  if (code.includes("MODEL_NOT_FOUND")) {
    return { code: "MODEL_NOT_FOUND", message: code.replace("MODEL_NOT_FOUND:", "") };
  }

  if (code.includes("TimeoutError") || code.includes("abort")) {
    return { code: "TIMEOUT", message: "Upstream timed out after 120s." };
  }

  if (code.includes("ECONNREFUSED") || code.includes("fetch failed")) {
    return { code: "OLLAMA_UNREACHABLE", message: "Ollama not reachable. Check base URL and whether Ollama is running." };
  }

  return { code: "UNKNOWN", message: code };
}

export async function POST(request: Request): Promise<Response> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const ip = getRequestIp(request);
  const limit = await checkAndConsumeLimits(auth.userId, ip);
  if (!limit.allowed) {
    return NextResponse.json({ error: limit.error }, { status: 429 });
  }

  const payload = (await request.json()) as ComparePayload;
  if (!payload.message?.trim()) {
    return NextResponse.json({ error: "message is required" }, { status: 400 });
  }

  if (payload.mode !== "compare") {
    return NextResponse.json({ error: "mode must be compare for this endpoint" }, { status: 400 });
  }

  if (!Array.isArray(payload.contenders) || payload.contenders.length < 2 || payload.contenders.length > 3) {
    return NextResponse.json({ error: "compare mode requires 2-3 contenders" }, { status: 400 });
  }

  const settings = await getUserSettings(auth.userId);
  const privacyMode = payload.privacyMode || settings.privacy_mode;
  if (privacyMode === "local_only" && payload.contenders.some((item) => !item.model)) {
    return NextResponse.json({ error: "local_only mode only supports explicit local models" }, { status: 400 });
  }

  const missingPersona = payload.contenders.find((item) => !getPersona(item.personaId));
  if (missingPersona) {
    return NextResponse.json({ error: `Unknown personaId '${missingPersona.personaId}'` }, { status: 400 });
  }

  const base = await getOllamaConfig(auth.userId);
  const installedModels = await getOllamaModels(auth.userId);
  const installedSet = new Set(installedModels.map((item) => item.name));

  const runId = randomUUID();
  logCompare("incoming", {
    userId: auth.userId,
    runId,
    mode: payload.mode,
    contenders: payload.contenders.map((c) => ({ laneId: c.id, model: c.model, personaId: c.personaId })),
    privacyMode,
  });

  const encoder = new TextEncoder();
  const requestStart = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let completedLanes = 0;
      const laneAborters: AbortController[] = [];

      const send = (event: string, data: Record<string, unknown>): void => {
        if (closed) return;
        controller.enqueue(encoder.encode(toSse(event, data)));
      };

      const sendPing = (): void => {
        if (closed) return;
        controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
      };

      const finishLane = (laneId: string, ok: boolean, stats: { durationMs: number; tokensForwarded: number }): void => {
        send("done", { laneId, ok, stats });
        completedLanes += 1;
        if (completedLanes >= payload.contenders.length && !closed) {
          send("done", { runId, ok: true, lanes: payload.contenders.length });
          closed = true;
          clearInterval(heartbeat);
          controller.close();
        }
      };

      const heartbeat = setInterval(sendPing, 15000);

      const onAbort = (): void => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        laneAborters.forEach((ab) => ab.abort());
        controller.close();
      };

      request.signal.addEventListener("abort", onAbort);

      const runLane = async (lane: CompareContender): Promise<void> => {
        const laneStart = Date.now();
        let tokensForwarded = 0;

        if (!installedSet.has(lane.model)) {
          send("error", {
            laneId: lane.id,
            code: "MODEL_NOT_FOUND",
            message: `Model '${lane.model}' is not installed. Install with: ollama pull ${lane.model}`,
          });
          finishLane(lane.id, false, { durationMs: Date.now() - laneStart, tokensForwarded });
          return;
        }

        const persona = getPersona(lane.personaId);
        if (!persona) {
          send("error", { laneId: lane.id, code: "UNKNOWN_PERSONA", message: `Unknown persona '${lane.personaId}'` });
          finishLane(lane.id, false, { durationMs: Date.now() - laneStart, tokensForwarded });
          return;
        }

        send("trace", { laneId: lane.id, type: "policy_check", ms: Date.now() - laneStart, message: "Lane policy validated." });

        const aborter = new AbortController();
        laneAborters.push(aborter);
        const timeout = setTimeout(() => aborter.abort(), 120000);

        logCompare("lane_start", { runId, laneId: lane.id, model: lane.model, personaId: lane.personaId });

        try {
          const upstream = await fetch(`${base.baseUrl}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: lane.model,
              messages: [
                { role: "system", content: persona.systemPrompt },
                { role: "user", content: payload.message },
              ],
              stream: true,
            }),
            signal: aborter.signal,
          });

          if (!upstream.ok || !upstream.body) {
            const snippet = (await upstream.text()).slice(0, 240);
            throw new Error(`MODEL_NOT_FOUND:${snippet || `upstream status ${upstream.status}`}`);
          }

          const reader = upstream.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let firstChunk = true;

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";

            for (const raw of lines) {
              const line = raw.trim();
              if (!line) continue;
              let parsed: { message?: { content?: string }; done?: boolean; error?: string };
              try {
                parsed = JSON.parse(line) as { message?: { content?: string }; done?: boolean; error?: string };
              } catch {
                continue;
              }

              if (firstChunk) {
                firstChunk = false;
                logCompare("lane_first_chunk", { runId, laneId: lane.id, firstChunkMs: Date.now() - laneStart });
              }

              if (parsed.error) {
                throw new Error(parsed.error);
              }

              const token = parsed.message?.content || "";
              if (token) {
                tokensForwarded += 1;
                send("token", { laneId: lane.id, text: token });
              }

              if (parsed.done) {
                break;
              }
            }
          }

          clearTimeout(timeout);
          send("trace", {
            laneId: lane.id,
            type: "generation",
            ms: Date.now() - laneStart,
            message: `Generation completed model=${lane.model} persona=${lane.personaId}`,
          });

          logCompare("lane_done", {
            runId,
            laneId: lane.id,
            model: lane.model,
            personaId: lane.personaId,
            durationMs: Date.now() - laneStart,
            tokensForwarded,
            ok: true,
          });

          finishLane(lane.id, true, { durationMs: Date.now() - laneStart, tokensForwarded });
        } catch (error) {
          clearTimeout(timeout);
          const mapped = mapError(error instanceof Error ? error.message : "unknown lane failure");
          send("error", { laneId: lane.id, code: mapped.code, message: mapped.message });
          logCompare("lane_error", {
            runId,
            laneId: lane.id,
            model: lane.model,
            personaId: lane.personaId,
            durationMs: Date.now() - laneStart,
            tokensForwarded,
            ok: false,
            code: mapped.code,
          });
          finishLane(lane.id, false, { durationMs: Date.now() - laneStart, tokensForwarded });
        }
      };

      payload.contenders.forEach((lane) => {
        runLane(lane).catch((error) => {
          const mapped = mapError(error instanceof Error ? error.message : "unknown");
          send("error", { laneId: lane.id, code: mapped.code, message: mapped.message });
          finishLane(lane.id, false, { durationMs: Date.now() - requestStart, tokensForwarded: 0 });
        });
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
