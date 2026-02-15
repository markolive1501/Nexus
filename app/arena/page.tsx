"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { withUserHeaders } from "@/lib/client-api";
import { ChatMessage } from "@/lib/types";

interface PersonaDef {
  personaId: string;
  name: string;
  version: number;
}

interface ModelDef {
  name: string;
  size: number;
  modified: string;
}

interface LaneState {
  id: string;
  model: string;
  personaId: string;
  content: string;
  trace: string[];
  error: string | null;
  done: boolean;
  ok: boolean;
  stats?: { durationMs: number; tokensForwarded: number };
  rating?: -1 | 1;
}

const initialMessages: ChatMessage[] = [
  {
    id: "m1",
    role: "assistant",
    content: "NEXUS Arena online. Use Compare mode to stream contenders side-by-side.",
    created_at: new Date().toISOString(),
  },
];

function uid(): string {
  return crypto.randomUUID();
}

export default function ArenaPage(): JSX.Element {
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<"single" | "compare">("single");
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [feedbackNotice, setFeedbackNotice] = useState("");
  const [activeModel, setActiveModel] = useState<string>("(loading...)");
  const [conversationId, setConversationId] = useState(() => uid());

  const [models, setModels] = useState<ModelDef[]>([]);
  const [personas, setPersonas] = useState<PersonaDef[]>([]);
  const [contenders, setContenders] = useState<Array<{ id: string; model: string; personaId: string }>>([
    { id: "lane-1", model: "", personaId: "balanced" },
    { id: "lane-2", model: "", personaId: "concise" },
  ]);

  const [runId, setRunId] = useState<string | null>(null);
  const [lanes, setLanes] = useState<Record<string, LaneState>>({});
  const [winnerLaneId, setWinnerLaneId] = useState<string | null>(null);
  const [latestAssistantId, setLatestAssistantId] = useState<string | null>(null);

  const personaOptions = useMemo(() => (personas.length > 0 ? personas : [{ personaId: "balanced", name: "Balanced", version: 1 }]), [personas]);

  useEffect(() => {
    Promise.all([
      fetch("/api/v1/settings/profile", withUserHeaders()).then((res) => res.json()),
      fetch("/api/v1/providers/ollama/models", withUserHeaders()).then((res) => res.json()),
      fetch("/api/v1/personas", withUserHeaders()).then((res) => res.json()),
    ])
      .then(([profileData, modelData, personaData]) => {
        const defaultModel = String(profileData.default_model || "");
        setActiveModel(defaultModel || "unknown");

        const listedModels = (modelData.models || []) as ModelDef[];
        setModels(listedModels);

        const loadedPersonas = (personaData.personas || []) as PersonaDef[];
        setPersonas(loadedPersonas);

        if (listedModels.length > 0) {
          setContenders((prev) =>
            prev.map((item, index) => ({
              ...item,
              model: item.model || listedModels[Math.min(index, listedModels.length - 1)].name,
            })),
          );
        }
      })
      .catch(() => setStreamError("Failed to load Arena dependencies (models/personas/settings)."));
  }, []);

  async function submitSingle(prompt: string): Promise<void> {
    const streamingAssistantId = uid();
    let assembled = "";

    setMessages((prev) => [
      ...prev,
      { id: streamingAssistantId, role: "assistant", content: "", created_at: new Date().toISOString() },
    ]);

    const response = await fetch(
      "/api/v1/chat/stream",
      withUserHeaders({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation_id: conversationId,
          message: prompt,
          provider_preference: "ollama",
        }),
      }),
    );

    if (!response.ok || !response.body) {
      throw new Error(`Single stream failed: ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() || "";

      for (const frame of frames) {
        const eventMatch = frame.match(/event: (.+)/);
        const dataMatch = frame.match(/data: (.+)/);
        if (!eventMatch || !dataMatch) continue;

        const eventName = eventMatch[1].trim();
        const payload = JSON.parse(dataMatch[1]) as Record<string, unknown>;

        if (eventName === "token") {
          assembled += String(payload.text || "");
          setMessages((prev) => prev.map((item) => (item.id === streamingAssistantId ? { ...item, content: assembled } : item)));
        }

        if (eventName === "error") {
          const msg = `${String(payload.code || "STREAM_ERROR")}: ${String(payload.message || "Unknown stream error")}`;
          setStreamError(msg);
          setMessages((prev) =>
            prev.map((item) => (item.id === streamingAssistantId ? { ...item, content: `Error: ${msg}` } : item)),
          );
        }

        if (eventName === "final") {
          const finalPayload = payload as {
            conversation_id: string;
            assistant_message_id: string;
            final: string;
            model_used?: string;
          };

          setConversationId(finalPayload.conversation_id);
          setLatestAssistantId(finalPayload.assistant_message_id);
          setActiveModel(String(finalPayload.model_used || "unknown"));
          setMessages((prev) =>
            prev.map((item) =>
              item.id === streamingAssistantId
                ? { ...item, id: finalPayload.assistant_message_id, content: finalPayload.final }
                : item,
            ),
          );
        }
      }
    }
  }

  async function submitCompare(prompt: string): Promise<void> {
    const selected = contenders.filter((item) => item.model.trim());
    if (selected.length < 2 || selected.length > 3) {
      throw new Error("Compare mode requires 2-3 contenders with selected models.");
    }

    const initialLanes: Record<string, LaneState> = {};
    selected.forEach((lane) => {
      initialLanes[lane.id] = {
        id: lane.id,
        model: lane.model,
        personaId: lane.personaId,
        content: "",
        trace: [],
        error: null,
        done: false,
        ok: false,
      };
    });

    setRunId(null);
    setWinnerLaneId(null);
    setLanes(initialLanes);

    const response = await fetch(
      "/api/v1/arena/compare/stream",
      withUserHeaders({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "compare",
          message: prompt,
          contenders: selected,
          privacyMode: "standard",
        }),
      }),
    );

    if (!response.ok || !response.body) {
      const payload = await response.json().catch(() => ({ error: "Unknown compare stream failure" }));
      throw new Error(String(payload.error || `Compare stream failed: ${response.status}`));
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() || "";

      for (const frame of frames) {
        if (frame.startsWith(":")) {
          continue;
        }

        const eventMatch = frame.match(/event: (.+)/);
        const dataMatch = frame.match(/data: (.+)/);
        if (!eventMatch || !dataMatch) continue;

        const eventName = eventMatch[1].trim();
        const payload = JSON.parse(dataMatch[1]) as Record<string, unknown>;

        if (eventName === "token") {
          const laneId = String(payload.laneId || "");
          if (!laneId) continue;
          const text = String(payload.text || "");
          setLanes((prev) => ({
            ...prev,
            [laneId]: {
              ...prev[laneId],
              content: `${prev[laneId]?.content || ""}${text}`,
            },
          }));
        }

        if (eventName === "trace") {
          const laneId = String(payload.laneId || "");
          if (!laneId) continue;
          const trace = `${String(payload.type || "trace")} (${String(payload.ms || 0)}ms): ${String(payload.message || "")}`;
          setLanes((prev) => ({
            ...prev,
            [laneId]: {
              ...prev[laneId],
              trace: [...(prev[laneId]?.trace || []), trace],
            },
          }));
        }

        if (eventName === "error") {
          const laneId = String(payload.laneId || "");
          if (!laneId) continue;
          const msg = `${String(payload.code || "LANE_ERROR")}: ${String(payload.message || "Unknown lane error")}`;
          setLanes((prev) => ({
            ...prev,
            [laneId]: {
              ...prev[laneId],
              error: msg,
            },
          }));
        }

        if (eventName === "done") {
          const laneId = String(payload.laneId || "");
          if (laneId) {
            setLanes((prev) => ({
              ...prev,
              [laneId]: {
                ...prev[laneId],
                done: true,
                ok: Boolean(payload.ok),
                stats: payload.stats as LaneState["stats"],
              },
            }));
          } else if (payload.runId) {
            setRunId(String(payload.runId));
          }
        }
      }
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!input.trim() || isStreaming) return;

    setIsStreaming(true);
    setStreamError(null);
    const prompt = input.trim();
    setInput("");

    setMessages((prev) => [
      ...prev,
      { id: uid(), role: "user", content: prompt, created_at: new Date().toISOString() },
    ]);

    try {
      if (mode === "single") {
        await submitSingle(prompt);
      } else {
        await submitCompare(prompt);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to run Arena request";
      setStreamError(msg);
      setMessages((prev) => [
        ...prev,
        { id: uid(), role: "assistant", content: `Error: ${msg}`, created_at: new Date().toISOString() },
      ]);
    } finally {
      setIsStreaming(false);
    }
  }

  async function submitSingleFeedback(score: -1 | 1): Promise<void> {
    if (!latestAssistantId) {
      setFeedbackNotice("No assistant response available for feedback yet.");
      return;
    }

    const response = await fetch(
      "/api/v1/chat/feedback",
      withUserHeaders({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation_id: conversationId,
          message_id: latestAssistantId,
          score,
          signal_type: score === 1 ? "thumbs_up" : "thumbs_down",
        }),
      }),
    );

    const result = (await response.json()) as { error?: string; learning_profile?: { avg_score: number } };
    if (!response.ok) {
      setFeedbackNotice(result.error || "Unable to submit feedback.");
      return;
    }

    setFeedbackNotice(`Feedback saved. Current learning score: ${(result.learning_profile?.avg_score || 0).toFixed(2)}.`);
  }

  async function submitCompareFeedback(winner?: string): Promise<void> {
    const laneEntries = Object.values(lanes);
    if (!runId || laneEntries.length === 0) {
      setFeedbackNotice("No compare run available for feedback.");
      return;
    }

    const response = await fetch(
      "/api/v1/arena/feedback",
      withUserHeaders({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId,
          winnerLaneId: winner || winnerLaneId || undefined,
          ratings: laneEntries
            .filter((lane) => lane.rating === 1 || lane.rating === -1)
            .map((lane) => ({ laneId: lane.id, score: lane.rating })),
          contenders: laneEntries.map((lane) => ({
            laneId: lane.id,
            model: lane.model,
            personaId: lane.personaId,
            latencyMs: lane.stats?.durationMs || 0,
            ok: lane.ok,
          })),
          prompt: messages[messages.length - 1]?.content || "",
        }),
      }),
    );

    if (!response.ok) {
      const payload = (await response.json()) as { error?: string };
      setFeedbackNotice(payload.error || "Failed to save compare feedback.");
      return;
    }

    setFeedbackNotice("Compare feedback recorded.");
  }

  const laneList = Object.values(lanes);

  function updateLane(index: number, patch: Partial<{ model: string; personaId: string }>): void {
    setContenders((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  }

  function addLane(): void {
    setContenders((prev) => {
      if (prev.length >= 3) return prev;
      return [...prev, { id: `lane-${prev.length + 1}`, model: models[0]?.name || "", personaId: "balanced" }];
    });
  }

  function removeLane(index: number): void {
    setContenders((prev) => {
      if (prev.length <= 2) return prev;
      return prev.filter((_, idx) => idx !== index);
    });
  }

  return (
    <section className="arena-page">
      <header>
        <h1>Arena</h1>
        <p>
          Mode: {mode.toUpperCase()} | Active model: {activeModel}
        </p>
        {mode === "compare" ? <p>Ask once. Compare answers. Rate each. Pick a winner.</p> : null}
        {streamError ? <p style={{ color: "#ff6f7d" }}>{streamError}</p> : null}
      </header>

      <div className="arena-grid">
        <motion.section className="panel chat-wrap" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
          <div className="chat-log">
            {messages.map((msg) => (
              <div key={msg.id} className={`bubble ${msg.role}`}>
                <strong>{msg.role === "assistant" ? "NEXUS" : "You"}</strong>
                <div>{msg.content}</div>
              </div>
            ))}
          </div>

          <div className="stack" style={{ marginTop: "0.8rem" }}>
            <label className="stack">
              Mode
              <select value={mode} onChange={(event) => setMode(event.target.value as "single" | "compare") }>
                <option value="single">Single</option>
                <option value="compare">Compare</option>
              </select>
            </label>

            {mode === "compare" ? (
              <div className="stack">
                <h3>Contenders (2-3)</h3>
                {contenders.map((lane, index) => (
                  <div key={lane.id} className="chat-input" style={{ alignItems: "center" }}>
                    <span style={{ minWidth: "65px", color: "#9adfff" }}>{lane.id}</span>
                    <select value={lane.model} onChange={(event) => updateLane(index, { model: event.target.value })}>
                      {models.map((model) => (
                        <option key={model.name} value={model.name}>
                          {model.name}
                        </option>
                      ))}
                    </select>
                    <select value={lane.personaId} onChange={(event) => updateLane(index, { personaId: event.target.value })}>
                      {personaOptions.map((persona) => (
                        <option key={persona.personaId} value={persona.personaId}>
                          {persona.name}
                        </option>
                      ))}
                    </select>
                    <button type="button" className="warn" onClick={() => removeLane(index)}>
                      Remove
                    </button>
                  </div>
                ))}

                <button type="button" onClick={addLane} disabled={contenders.length >= 3}>
                  Add Lane
                </button>
              </div>
            ) : null}
          </div>

          <form className="chat-input" onSubmit={onSubmit}>
            <input value={input} onChange={(event) => setInput(event.target.value)} placeholder="Ask NEXUS..." aria-label="message" />
            <button type="submit" disabled={isStreaming}>{isStreaming ? "Streaming..." : "Send"}</button>
          </form>

          {mode === "single" ? (
            <div className="metric">
              <h3>Rate Last Response</h3>
              <div className="chat-input">
                <button type="button" onClick={() => submitSingleFeedback(1)}>Thumb Up</button>
                <button type="button" className="warn" onClick={() => submitSingleFeedback(-1)}>Thumb Down</button>
              </div>
            </div>
          ) : null}
          {feedbackNotice ? <p>{feedbackNotice}</p> : null}
        </motion.section>

        <motion.aside className="panel trace-wrap" initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.3 }}>
          {mode === "single" ? (
            <>
              <h2>Single Trace</h2>
              <p>Use Compare mode to render lane cards and pick winners.</p>
            </>
          ) : (
            <>
              <h2>Response Lanes</h2>
              <div className="lane-grid">
                {laneList.map((lane) => (
                  <article key={lane.id} className="lane-card">
                    <header className="lane-head">
                      <strong>{lane.id}</strong>
                      <span>Model: {lane.model}</span>
                    </header>
                    <p>Persona: {lane.personaId}</p>
                    <div className="lane-content">{lane.content || "Awaiting tokens..."}</div>
                    {lane.error ? <p style={{ color: "#ff6f7d" }}>{lane.error}</p> : null}
                    <div className="trace-list">
                      {(lane.trace.length ? lane.trace.slice(-3) : ["Awaiting trace..."]).map((trace) => (
                        <div key={`${lane.id}-${trace}`} className="trace-item">{trace}</div>
                      ))}
                    </div>
                    <div className="chat-input" style={{ marginTop: "0.5rem" }}>
                      <button type="button" onClick={() => setLanes((prev) => ({ ...prev, [lane.id]: { ...prev[lane.id], rating: 1 } }))}>Good</button>
                      <button type="button" className="warn" onClick={() => setLanes((prev) => ({ ...prev, [lane.id]: { ...prev[lane.id], rating: -1 } }))}>Bad</button>
                      <button
                        type="button"
                        onClick={() => {
                          setWinnerLaneId(lane.id);
                          submitCompareFeedback(lane.id).catch(() => setFeedbackNotice("Failed to record winner."));
                        }}
                      >
                        Pick Winner
                      </button>
                    </div>
                    <p>{lane.done ? (lane.ok ? "Done" : "Failed") : "Streaming"}</p>
                  </article>
                ))}
              </div>
              {winnerLaneId ? <p>Winner: {winnerLaneId}</p> : null}
              {laneList.length > 0 ? (
                <button type="button" onClick={() => submitCompareFeedback().catch(() => setFeedbackNotice("Failed to save compare feedback."))}>
                  Save Compare Feedback
                </button>
              ) : null}
            </>
          )}
        </motion.aside>
      </div>
    </section>
  );
}
