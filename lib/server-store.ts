import path from "node:path";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  ChatFeedback,
  ConversationRecord,
  FeedbackEventRecord,
  LearningProfileRecord,
  MemoryEdge,
  MemoryNode,
  MemoryGraphResponse,
  Provider,
  ProviderStatus,
  ProvidersResponse,
  UserSettings,
} from "@/lib/types";

const STORE_DIR = path.join(process.cwd(), "data");
const STORE_PATH = path.join(STORE_DIR, "nexus-store.json");
const SCORE_WINDOW = 20;
const STOPWORDS = new Set([
  "the",
  "and",
  "that",
  "with",
  "from",
  "this",
  "have",
  "your",
  "about",
  "through",
  "then",
  "into",
  "would",
  "there",
  "what",
  "when",
  "where",
  "which",
  "while",
  "will",
  "route",
  "using",
  "user",
]);

const DAILY_LIMIT = 500;
const IP_MINUTE_LIMIT = 60;

interface ProviderKeyRecord {
  provider: Provider;
  encrypted_key: string | null;
  key_fingerprint: string | null;
  status: "connected" | "missing" | "invalid" | "error";
  default_model: string;
  last_validated_at: string | null;
  created_at: string;
  updated_at: string;
}

interface TenantRecord {
  settings: UserSettings;
  providers: Record<Provider, ProviderKeyRecord>;
  learning_profile: LearningProfileRecord;
}

interface MemoryNodeRecord extends MemoryNode {
  hits: number;
}

interface MemoryEdgeRecord extends MemoryEdge {
  hits: number;
  first_seen_at: string;
  source_ref: string;
}

interface AuditEvent {
  event_id: string;
  user_id: string;
  event_type: string;
  occurred_at: string;
  ip_hash: string;
  request_id: string;
  details: Record<string, string | number | boolean | null>;
}

interface TelemetryRun {
  run_id: string;
  user_id: string;
  route: string;
  provider: Provider;
  model: string;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  status: "ok" | "warn" | "blocked";
  created_at: string;
}

interface ArenaRunSignal {
  run_id: string;
  user_id: string;
  prompt_fingerprint: string;
  contenders: Array<{ lane_id: string; model: string; persona_id: string; latency_ms: number; ok: boolean }>;
  winner_lane_id: string | null;
  ratings: Array<{ lane_id: string; score: -1 | 1 }>;
  created_at: string;
}

interface RateState {
  daily: Record<string, { date: string; count: number }>;
  minute_ip: Record<string, { minute: string; count: number }>;
}

interface StoreData {
  tenants: Record<string, TenantRecord>;
  conversations: Record<string, ConversationRecord>;
  feedback_events: Record<string, FeedbackEventRecord>;
  feedback_index: Record<string, string>;
  memory_nodes: Record<string, Record<string, MemoryNodeRecord>>;
  memory_edges: Record<string, Record<string, MemoryEdgeRecord>>;
  audit_events: AuditEvent[];
  telemetry_runs: TelemetryRun[];
  arena_runs: ArenaRunSignal[];
  rate_state: RateState;
}

const defaultSettings: UserSettings = {
  default_provider: "auto",
  default_model: "llama3.1:8b",
  ollama_base_url: "http://localhost:11434",
  temperature: 0.3,
  max_tokens: 1024,
  style_pref: "balanced",
  privacy_mode: "standard",
  retention_days: 180,
  fallback_order: ["ollama", "openai", "anthropic", "huggingface"],
};

function nowIso(): string {
  return new Date().toISOString();
}

function buildProviders(now: string): Record<Provider, ProviderKeyRecord> {
  return {
    ollama: {
      provider: "ollama",
      encrypted_key: "local",
      key_fingerprint: "ocal",
      status: "connected",
      default_model: "llama3.1:8b",
      last_validated_at: now,
      created_at: now,
      updated_at: now,
    },
    openai: {
      provider: "openai",
      encrypted_key: null,
      key_fingerprint: null,
      status: "missing",
      default_model: "gpt-4o-mini",
      last_validated_at: null,
      created_at: now,
      updated_at: now,
    },
    anthropic: {
      provider: "anthropic",
      encrypted_key: null,
      key_fingerprint: null,
      status: "missing",
      default_model: "claude-3-5-haiku-latest",
      last_validated_at: null,
      created_at: now,
      updated_at: now,
    },
    huggingface: {
      provider: "huggingface",
      encrypted_key: null,
      key_fingerprint: null,
      status: "missing",
      default_model: "HuggingFaceH4/zephyr-7b-beta",
      last_validated_at: null,
      created_at: now,
      updated_at: now,
    },
  };
}

function emptyStore(): StoreData {
  return {
    tenants: {},
    conversations: {},
    feedback_events: {},
    feedback_index: {},
    memory_nodes: {},
    memory_edges: {},
    audit_events: [],
    telemetry_runs: [],
    arena_runs: [],
    rate_state: {
      daily: {},
      minute_ip: {},
    },
  };
}

async function readStore(): Promise<StoreData> {
  await mkdir(STORE_DIR, { recursive: true });
  try {
    const raw = await readFile(STORE_PATH, "utf8");
    return JSON.parse(raw) as StoreData;
  } catch {
    const created = emptyStore();
    await writeFile(STORE_PATH, JSON.stringify(created, null, 2), "utf8");
    return created;
  }
}

async function saveStore(store: StoreData): Promise<void> {
  await mkdir(STORE_DIR, { recursive: true });
  await writeFile(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
}

function ensureTenant(store: StoreData, userId: string): TenantRecord {
  const existing = store.tenants[userId];
  if (existing) {
    return existing;
  }

  const now = nowIso();
  const created: TenantRecord = {
    settings: { ...defaultSettings },
    providers: buildProviders(now),
    learning_profile: {
      user_id: userId,
      recent_score_window: [],
      avg_score: 0,
      last_micro_update_at: null,
    },
  };

  store.tenants[userId] = created;
  store.memory_nodes[userId] = {};
  store.memory_edges[userId] = {};
  return created;
}

function hashId(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}

function getKek(): Buffer {
  const secret = process.env.NEXUS_KEK || "nexus-dev-kek-change-me";
  return createHash("sha256").update(secret).digest();
}

function deriveDek(userId: string): Buffer {
  return createHmac("sha256", getKek()).update(`dek:${userId}:v1`).digest().subarray(0, 32);
}

function encryptForUser(userId: string, plaintext: string): string {
  const iv = randomBytes(12);
  const dek = deriveDek(userId);
  const cipher = createCipheriv("aes-256-gcm", dek, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${encrypted.toString("base64")}.${tag.toString("base64")}`;
}

function decryptForUser(userId: string, payload: string): string {
  const [ivRaw, encRaw, tagRaw] = payload.split(".");
  const iv = Buffer.from(ivRaw, "base64");
  const enc = Buffer.from(encRaw, "base64");
  const tag = Buffer.from(tagRaw, "base64");
  const decipher = createDecipheriv("aes-256-gcm", deriveDek(userId), iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(enc), decipher.final()]);
  return plain.toString("utf8");
}

function keySuffix(raw: string): string {
  return raw.slice(-4).padStart(4, "*");
}

function tokenEstimate(text: string): number {
  return Math.max(1, Math.ceil(text.trim().split(/\s+/).length * 1.3));
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "http://localhost:11434";
  return trimmed.replace(/\/+$/, "");
}

function extractTerms(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((part) => part.length >= 4 && !STOPWORDS.has(part));

  const unique = new Set(words);
  return Array.from(unique).slice(0, 12);
}

function nodeType(label: string): "entity" | "topic" | "preference" {
  if (label.includes("prefer") || label.includes("style") || label.includes("concise")) {
    return "preference";
  }

  if (/^[a-z0-9]+$/.test(label) && label.length <= 10) {
    return "topic";
  }

  return "entity";
}

function upsertMemoryGraph(store: StoreData, userId: string, sourceRef: string, text: string): void {
  const terms = extractTerms(text);
  const now = nowIso();
  const nodeMap = store.memory_nodes[userId] || {};
  const edgeMap = store.memory_edges[userId] || {};

  terms.forEach((term) => {
    const id = hashId(`${userId}:node:${term}`);
    const existing = nodeMap[id];
    if (existing) {
      existing.hits += 1;
      existing.last_seen_at = now;
      existing.confidence = Math.min(0.99, 0.45 + existing.hits * 0.04);
      existing.relevance = Math.min(0.99, 0.35 + existing.hits * 0.05);
      return;
    }

    nodeMap[id] = {
      id,
      label: term,
      type: nodeType(term),
      confidence: 0.52,
      relevance: 0.5,
      first_seen_at: now,
      last_seen_at: now,
      hits: 1,
    };
  });

  for (let i = 0; i < terms.length - 1; i += 1) {
    const source = hashId(`${userId}:node:${terms[i]}`);
    const target = hashId(`${userId}:node:${terms[i + 1]}`);
    const id = hashId(`${userId}:edge:${source}:${target}:related_to`);
    const existing = edgeMap[id];
    if (existing) {
      existing.hits += 1;
      existing.last_seen_at = now;
      existing.confidence = Math.min(0.95, 0.4 + existing.hits * 0.04);
      existing.weight = Math.min(0.95, 0.3 + existing.hits * 0.04);
      continue;
    }

    edgeMap[id] = {
      id,
      source,
      target,
      relation: "related_to",
      confidence: 0.5,
      weight: 0.45,
      last_seen_at: now,
      first_seen_at: now,
      source_ref: sourceRef,
      hits: 1,
    };
  }

  store.memory_nodes[userId] = nodeMap;
  store.memory_edges[userId] = edgeMap;
}

function feedbackKey(userId: string, payload: ChatFeedback): string {
  return payload.idempotency_key || `${userId}:${payload.conversation_id}:${payload.message_id}:${payload.signal_type}`;
}

function minuteBucket(now: Date): string {
  return `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}-${now.getUTCHours()}-${now.getUTCMinutes()}`;
}

function dayBucket(now: Date): string {
  return `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`;
}

export async function checkAndConsumeLimits(userId: string, ip: string): Promise<{ allowed: boolean; error?: string }> {
  const now = new Date();
  const minute = minuteBucket(now);
  const day = dayBucket(now);
  const store = await readStore();

  const userState = store.rate_state.daily[userId];
  if (!userState || userState.date !== day) {
    store.rate_state.daily[userId] = { date: day, count: 0 };
  }

  const ipState = store.rate_state.minute_ip[ip];
  if (!ipState || ipState.minute !== minute) {
    store.rate_state.minute_ip[ip] = { minute, count: 0 };
  }

  store.rate_state.daily[userId].count += 1;
  store.rate_state.minute_ip[ip].count += 1;

  const blockedDaily = store.rate_state.daily[userId].count > DAILY_LIMIT;
  const blockedIp = store.rate_state.minute_ip[ip].count > IP_MINUTE_LIMIT;

  await saveStore(store);

  if (blockedDaily) {
    return { allowed: false, error: "daily request limit reached" };
  }

  if (blockedIp) {
    return { allowed: false, error: "ip minute limit reached" };
  }

  return { allowed: true };
}

export async function getUserSettings(userId: string): Promise<UserSettings> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);
  await saveStore(store);
  return tenant.settings;
}

export async function patchUserSettings(userId: string, payload: Partial<UserSettings>): Promise<UserSettings> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);
  const nextSettings = { ...tenant.settings, ...payload };
  if (nextSettings.ollama_base_url) {
    nextSettings.ollama_base_url = normalizeBaseUrl(nextSettings.ollama_base_url);
  }

  tenant.settings = nextSettings;
  tenant.providers.ollama.default_model = nextSettings.default_model;
  await saveStore(store);
  return tenant.settings;
}

export async function getProviderStatuses(userId: string): Promise<ProvidersResponse> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);
  await saveStore(store);

  const providers: ProviderStatus[] = Object.values(tenant.providers).map((item) => ({
    provider: item.provider,
    status: item.status,
    fingerprint_suffix: item.key_fingerprint,
    last_validated_at: item.last_validated_at,
    default_model: item.default_model,
  }));

  return {
    providers,
    fallback_order: tenant.settings.fallback_order,
    local_only: tenant.settings.privacy_mode === "local_only",
  };
}

export async function getOllamaConfig(userId: string): Promise<{ baseUrl: string; model: string }> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);
  if (!tenant.settings.ollama_base_url) {
    tenant.settings.ollama_base_url = "http://localhost:11434";
  }

  await saveStore(store);
  return {
    baseUrl: normalizeBaseUrl(tenant.settings.ollama_base_url),
    model: tenant.settings.default_model,
  };
}

export async function getOllamaModels(userId: string): Promise<Array<{ name: string; size: number; modified: string }>> {
  const config = await getOllamaConfig(userId);
  const response = await fetch(`${config.baseUrl}/api/tags`, { method: "GET" });
  if (!response.ok) {
    const errorSnippet = (await response.text()).slice(0, 220);
    throw new Error(`OLLAMA_TAGS_FAILED:${response.status}:${errorSnippet}`);
  }

  const payload = (await response.json()) as {
    models?: Array<{ name: string; size?: number; modified_at?: string }>;
  };

  return (payload.models || []).map((model) => ({
    name: model.name,
    size: model.size || 0,
    modified: model.modified_at || "",
  }));
}

export async function validateOllamaModel(userId: string, model: string): Promise<boolean> {
  const models = await getOllamaModels(userId);
  return models.some((item) => item.name === model);
}

export async function getOllamaDiagnostics(userId: string): Promise<{
  base_url: string;
  active_model: string;
  reachable: boolean;
  models_count: number;
  last_error: string | null;
}> {
  const config = await getOllamaConfig(userId);
  try {
    const models = await getOllamaModels(userId);
    return {
      base_url: config.baseUrl,
      active_model: config.model,
      reachable: true,
      models_count: models.length,
      last_error: null,
    };
  } catch (error) {
    return {
      base_url: config.baseUrl,
      active_model: config.model,
      reachable: false,
      models_count: 0,
      last_error: error instanceof Error ? error.message : "ollama diagnostics failed",
    };
  }
}

export async function upsertProviderKey(userId: string, provider: Provider, key: string, defaultModel?: string): Promise<ProviderStatus> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);
  const now = nowIso();

  const current = tenant.providers[provider];
  const encrypted = provider === "ollama" ? "local" : encryptForUser(userId, key);
  tenant.providers[provider] = {
    ...current,
    encrypted_key: encrypted,
    key_fingerprint: provider === "ollama" ? "ocal" : keySuffix(key),
    status: "connected",
    default_model: defaultModel || current.default_model,
    last_validated_at: now,
    updated_at: now,
  };

  await appendAudit(store, {
    user_id: userId,
    event_type: current.encrypted_key ? "provider_key_rotated" : "provider_key_created",
    details: { provider },
  });

  await saveStore(store);

  const updated = tenant.providers[provider];
  return {
    provider,
    status: updated.status,
    fingerprint_suffix: updated.key_fingerprint,
    last_validated_at: updated.last_validated_at,
    default_model: updated.default_model,
  };
}

export async function removeProviderKey(userId: string, provider: Provider): Promise<void> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);
  const now = nowIso();

  tenant.providers[provider] = {
    ...tenant.providers[provider],
    encrypted_key: provider === "ollama" ? "local" : null,
    key_fingerprint: provider === "ollama" ? "ocal" : null,
    status: provider === "ollama" ? "connected" : "missing",
    last_validated_at: provider === "ollama" ? now : null,
    updated_at: now,
  };

  await appendAudit(store, {
    user_id: userId,
    event_type: "provider_key_deleted",
    details: { provider },
  });

  await saveStore(store);
}

export async function validateProvider(userId: string, provider: Provider): Promise<{ valid: boolean; status: ProviderStatus["status"] }> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);
  const providerRecord = tenant.providers[provider];

  if (provider === "ollama") {
    return { valid: true, status: "connected" };
  }

  const valid = providerRecord.encrypted_key !== null;
  providerRecord.status = valid ? "connected" : "missing";
  providerRecord.last_validated_at = nowIso();

  await appendAudit(store, {
    user_id: userId,
    event_type: "provider_key_validated",
    details: { provider, valid },
  });

  await saveStore(store);
  return { valid, status: providerRecord.status };
}

export async function persistChatRun(input: {
  userId: string;
  conversationId?: string;
  message: string;
  model?: string;
  provider?: Provider;
  latencyMs: number;
  assistantReply: string;
}): Promise<{ conversation: ConversationRecord; assistantMessageId: string }> {
  const store = await readStore();
  const tenant = ensureTenant(store, input.userId);
  const now = nowIso();
  const conversationId = input.conversationId || randomUUID();
  const provider = input.provider || "ollama";

  if (tenant.settings.privacy_mode === "local_only" && provider !== "ollama") {
    throw new Error("local_only mode blocks cloud providers");
  }

  const existing = store.conversations[conversationId];
  if (existing && existing.user_id !== input.userId) {
    throw new Error("forbidden conversation scope");
  }

  const conversation: ConversationRecord =
    existing ||
    {
      id: conversationId,
      user_id: input.userId,
      messages: [],
      model_used: input.model || tenant.settings.default_model,
      provider_used: provider,
      tokens_in: 0,
      tokens_out: 0,
      latency_ms: 0,
      created_at: now,
      updated_at: now,
    };

  const message = input.message.trim();
  const reply = input.assistantReply.trim();

  const userMessage = { id: randomUUID(), role: "user" as const, content: message, created_at: now };
  const assistantMessage = { id: randomUUID(), role: "assistant" as const, content: reply, created_at: now };

  conversation.messages.push(userMessage, assistantMessage);
  conversation.tokens_in += tokenEstimate(message);
  conversation.tokens_out += tokenEstimate(reply);
  conversation.latency_ms = input.latencyMs;
  conversation.provider_used = provider;
  conversation.model_used = input.model || conversation.model_used;
  conversation.updated_at = now;

  store.conversations[conversationId] = conversation;
  upsertMemoryGraph(store, input.userId, conversationId, `${message} ${reply}`);

  store.telemetry_runs.push({
    run_id: randomUUID(),
    user_id: input.userId,
    route: "/v1/chat/stream",
    provider,
    model: conversation.model_used,
    latency_ms: input.latencyMs,
    tokens_in: conversation.tokens_in,
    tokens_out: conversation.tokens_out,
    status: "ok",
    created_at: now,
  });

  await saveStore(store);

  return { conversation, assistantMessageId: assistantMessage.id };
}

export async function persistFeedback(
  userId: string,
  payload: ChatFeedback,
): Promise<{ event: FeedbackEventRecord; duplicate: boolean; profile: LearningProfileRecord } | null> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);
  const conversation = store.conversations[payload.conversation_id];

  if (!conversation || conversation.user_id !== userId) {
    return null;
  }

  const key = feedbackKey(userId, payload);
  const existingEventId = store.feedback_index[key];
  if (existingEventId) {
    return {
      event: store.feedback_events[existingEventId],
      duplicate: true,
      profile: tenant.learning_profile,
    };
  }

  const now = nowIso();
  const eventId = randomUUID();
  const event: FeedbackEventRecord = {
    ...payload,
    id: eventId,
    user_id: userId,
    created_at: now,
  };

  store.feedback_events[eventId] = event;
  store.feedback_index[key] = eventId;

  tenant.learning_profile.recent_score_window.push(payload.score);
  if (tenant.learning_profile.recent_score_window.length > SCORE_WINDOW) {
    tenant.learning_profile.recent_score_window = tenant.learning_profile.recent_score_window.slice(-SCORE_WINDOW);
  }

  const total = tenant.learning_profile.recent_score_window.reduce((sum, value) => sum + value, 0);
  tenant.learning_profile.avg_score = total / tenant.learning_profile.recent_score_window.length;
  tenant.learning_profile.last_micro_update_at = now;

  await appendAudit(store, {
    user_id: userId,
    event_type: "feedback_recorded",
    details: {
      conversation_id: payload.conversation_id,
      message_id: payload.message_id,
      score: payload.score,
      signal_type: payload.signal_type,
    },
  });

  await saveStore(store);
  return { event, duplicate: false, profile: tenant.learning_profile };
}

export async function persistArenaFeedback(input: {
  userId: string;
  runId: string;
  winnerLaneId?: string;
  ratings?: Array<{ laneId: string; score: -1 | 1 }>;
  contenders: Array<{ laneId: string; model: string; personaId: string; latencyMs: number; ok: boolean }>;
  promptFingerprint: string;
}): Promise<void> {
  const store = await readStore();
  ensureTenant(store, input.userId);

  const signal: ArenaRunSignal = {
    run_id: input.runId,
    user_id: input.userId,
    prompt_fingerprint: input.promptFingerprint,
    contenders: input.contenders.map((lane) => ({
      lane_id: lane.laneId,
      model: lane.model,
      persona_id: lane.personaId,
      latency_ms: lane.latencyMs,
      ok: lane.ok,
    })),
    winner_lane_id: input.winnerLaneId || null,
    ratings: (input.ratings || []).map((rating) => ({ lane_id: rating.laneId, score: rating.score })),
    created_at: nowIso(),
  };

  store.arena_runs.push(signal);
  await appendAudit(store, {
    user_id: input.userId,
    event_type: "arena_feedback_recorded",
    details: {
      run_id: input.runId,
      winner_lane_id: input.winnerLaneId || null,
      contender_count: input.contenders.length,
    },
  });

  await saveStore(store);
}

export async function getMemoryGraph(
  userId: string,
  options?: { minConfidence?: number; limitNodes?: number },
): Promise<MemoryGraphResponse> {
  const store = await readStore();
  ensureTenant(store, userId);

  const minConfidence = options?.minConfidence ?? 0.35;
  const limitNodes = options?.limitNodes ?? 200;
  const nodes = Object.values(store.memory_nodes[userId] || {})
    .filter((node) => node.confidence >= minConfidence)
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, limitNodes)
    .map(({ hits: _hits, ...node }) => node);

  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = Object.values(store.memory_edges[userId] || {})
    .filter((edge) => edge.confidence >= minConfidence && nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .map(({ hits: _hits, first_seen_at: _first, source_ref: _ref, ...edge }) => edge);

  return { nodes, edges };
}

export async function exportUserData(userId: string): Promise<Record<string, unknown>> {
  const store = await readStore();
  ensureTenant(store, userId);

  return {
    tenant: store.tenants[userId],
    conversations: Object.values(store.conversations).filter((item) => item.user_id === userId),
    feedback_events: Object.values(store.feedback_events).filter((item) => item.user_id === userId),
    memory_nodes: Object.values(store.memory_nodes[userId] || {}),
    memory_edges: Object.values(store.memory_edges[userId] || {}),
    audit_events: store.audit_events.filter((item) => item.user_id === userId),
    arena_runs: store.arena_runs.filter((item) => item.user_id === userId),
  };
}

export async function deleteUserData(userId: string): Promise<{ deletion_receipt_id: string }> {
  const store = await readStore();

  delete store.tenants[userId];
  delete store.memory_nodes[userId];
  delete store.memory_edges[userId];

  for (const [conversationId, conversation] of Object.entries(store.conversations)) {
    if (conversation.user_id === userId) {
      delete store.conversations[conversationId];
    }
  }

  for (const [eventId, event] of Object.entries(store.feedback_events)) {
    if (event.user_id === userId) {
      delete store.feedback_events[eventId];
    }
  }

  for (const [key, eventId] of Object.entries(store.feedback_index)) {
    const event = store.feedback_events[eventId];
    if (!event || event.user_id === userId) {
      delete store.feedback_index[key];
    }
  }

  store.arena_runs = store.arena_runs.filter((item) => item.user_id !== userId);

  await appendAudit(store, {
    user_id: userId,
    event_type: "account_deleted",
    details: {},
  });

  await saveStore(store);
  return { deletion_receipt_id: randomUUID() };
}

export async function getOpsMetrics(): Promise<{ telemetry_count: number; audit_count: number; users: number; avg_latency_ms: number }> {
  const store = await readStore();
  const telemetryCount = store.telemetry_runs.length;
  const totalLatency = store.telemetry_runs.reduce((sum, item) => sum + item.latency_ms, 0);

  return {
    telemetry_count: telemetryCount,
    audit_count: store.audit_events.length,
    users: Object.keys(store.tenants).length,
    avg_latency_ms: telemetryCount === 0 ? 0 : Math.round(totalLatency / telemetryCount),
  };
}

async function appendAudit(
  store: StoreData,
  input: { user_id: string; event_type: string; details: Record<string, string | number | boolean | null> },
): Promise<void> {
  const requestSeed = randomUUID();
  store.audit_events.push({
    event_id: randomUUID(),
    user_id: input.user_id,
    event_type: input.event_type,
    occurred_at: nowIso(),
    ip_hash: hashId(`ip:${requestSeed}`),
    request_id: requestSeed,
    details: input.details,
  });
}

export async function resolveProvider(userId: string, preferred: "auto" | Provider): Promise<{ provider: Provider; model: string }> {
  const store = await readStore();
  const tenant = ensureTenant(store, userId);

  const fallback = preferred === "auto" ? tenant.settings.fallback_order : [preferred, ...tenant.settings.fallback_order.filter((x) => x !== preferred)];
  for (const provider of fallback) {
    const config = tenant.providers[provider];
    if (provider === "ollama") {
      return { provider, model: config.default_model };
    }

    if (tenant.settings.privacy_mode === "local_only") {
      continue;
    }

    if (config.encrypted_key) {
      // Decrypt as liveness check so broken envelopes fail fast.
      decryptForUser(userId, config.encrypted_key);
      return { provider, model: config.default_model };
    }
  }

  return { provider: "ollama", model: tenant.providers.ollama.default_model };
}

export async function resetStoreForTests(): Promise<void> {
  await rm(STORE_PATH, { force: true });
}
