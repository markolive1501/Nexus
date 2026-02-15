export type Provider = "ollama" | "openai" | "anthropic" | "huggingface";
export type ProviderPreference = "auto" | Provider;
export type PrivacyMode = "standard" | "local_only";

export interface ProviderStatus {
  provider: Provider;
  status: "connected" | "missing" | "invalid" | "error";
  fingerprint_suffix: string | null;
  last_validated_at: string | null;
  default_model: string;
}

export interface ProvidersResponse {
  providers: ProviderStatus[];
  fallback_order: Provider[];
  local_only: boolean;
}

export interface UserSettings {
  default_provider: ProviderPreference;
  default_model: string;
  ollama_base_url: string;
  temperature: number;
  max_tokens: number;
  style_pref: "concise" | "balanced" | "detailed";
  privacy_mode: PrivacyMode;
  retention_days: number;
  fallback_order: Provider[];
}

export interface MemoryNode {
  id: string;
  label: string;
  type: "entity" | "topic" | "preference";
  confidence: number;
  relevance: number;
  first_seen_at: string;
  last_seen_at: string;
}

export interface MemoryEdge {
  id: string;
  source: string;
  target: string;
  relation: "mentions" | "prefers" | "related_to";
  confidence: number;
  weight: number;
  last_seen_at: string;
}

export interface MemoryGraphResponse {
  nodes: MemoryNode[];
  edges: MemoryEdge[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export interface ChatFeedback {
  conversation_id: string;
  message_id: string;
  score: -1 | 1;
  signal_type: "thumbs_up" | "thumbs_down";
  reason?: string;
  idempotency_key?: string;
}

export interface ConversationRecord {
  id: string;
  user_id: string;
  messages: ChatMessage[];
  model_used: string;
  provider_used: Provider;
  tokens_in: number;
  tokens_out: number;
  latency_ms: number;
  created_at: string;
  updated_at: string;
}

export interface FeedbackEventRecord extends ChatFeedback {
  id: string;
  user_id: string;
  created_at: string;
}

export interface LearningProfileRecord {
  user_id: string;
  recent_score_window: number[];
  avg_score: number;
  last_micro_update_at: string | null;
}
