"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { ProviderCard } from "@/components/provider-card";
import { withUserHeaders } from "@/lib/client-api";
import { ProvidersResponse, ProviderStatus, UserSettings } from "@/lib/types";

interface OllamaModel {
  name: string;
  size: number;
  modified: string;
}

interface OllamaDiagnostics {
  base_url: string;
  active_model: string;
  reachable: boolean;
  models_count: number;
  last_error: string | null;
}

const emptySettings: UserSettings = {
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

export default function SettingsPage(): JSX.Element {
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [profile, setProfile] = useState<UserSettings>(emptySettings);
  const [keyInput, setKeyInput] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [message, setMessage] = useState<string>("");
  const [ollamaModels, setOllamaModels] = useState<OllamaModel[]>([]);
  const [diagnostics, setDiagnostics] = useState<OllamaDiagnostics | null>(null);

  const loadModels = useCallback(async (): Promise<void> => {
    const res = await fetch("/api/v1/providers/ollama/models", withUserHeaders());
    const data = (await res.json()) as { models?: OllamaModel[]; message?: string };

    if (!res.ok) {
      setMessage(data.message || "Failed to fetch Ollama models.");
      setOllamaModels([]);
      return;
    }

    setOllamaModels(data.models || []);
  }, []);

  const loadDiagnostics = useCallback(async (): Promise<void> => {
    const res = await fetch("/api/v1/providers/ollama/diagnostics", withUserHeaders());
    const data = (await res.json()) as OllamaDiagnostics;
    setDiagnostics(data);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    const [providersRes, profileRes] = await Promise.all([
      fetch("/api/v1/settings/providers", withUserHeaders()),
      fetch("/api/v1/settings/profile", withUserHeaders()),
    ]);

    const providersData = (await providersRes.json()) as ProvidersResponse;
    const profileData = (await profileRes.json()) as UserSettings;

    setProviders(providersData);
    setProfile(profileData);
    await Promise.all([loadModels(), loadDiagnostics()]);
  }, [loadDiagnostics, loadModels]);

  useEffect(() => {
    refresh().catch(() => setMessage("Failed to load settings."));
  }, [refresh]);

  async function onConnect(provider: ProviderStatus["provider"]): Promise<void> {
    if (!keyInput && provider !== "ollama") {
      setMessage("Paste an API key to connect this provider.");
      return;
    }

    const response = await fetch(
      `/api/v1/settings/providers/${provider}/key`,
      withUserHeaders({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: provider === "ollama" ? "local" : keyInput,
          default_model: modelInput || undefined,
          validate_now: true,
        }),
      }),
    );

    if (!response.ok) {
      const payload = (await response.json()) as { error?: string };
      setMessage(payload.error || "Provider key update failed.");
      return;
    }

    setKeyInput("");
    setModelInput("");
    setMessage(`${provider} key connected.`);
    await refresh();
  }

  async function onValidate(provider: ProviderStatus["provider"]): Promise<void> {
    const response = await fetch(
      `/api/v1/settings/providers/${provider}/validate`,
      withUserHeaders({ method: "POST" }),
    );

    const data = (await response.json()) as { valid: boolean; status: string };
    setMessage(`${provider} validation: ${data.valid ? "ok" : data.status}`);
    await refresh();
  }

  async function onRemove(provider: ProviderStatus["provider"]): Promise<void> {
    await fetch(
      `/api/v1/settings/providers/${provider}/key`,
      withUserHeaders({ method: "DELETE" }),
    );

    setMessage(`${provider} key removed.`);
    await refresh();
  }

  async function onSaveProfile(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (profile.default_provider === "ollama" || profile.default_provider === "auto") {
      const exists = ollamaModels.some((model) => model.name === profile.default_model);
      if (ollamaModels.length > 0 && !exists) {
        setMessage(`Model not installed. Install with: ollama pull ${profile.default_model}`);
        return;
      }
    }

    const response = await fetch(
      "/api/v1/settings/profile",
      withUserHeaders({
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile),
      }),
    );

    if (!response.ok) {
      const payload = (await response.json()) as { error?: string };
      setMessage(payload.error || "Profile settings update failed.");
      return;
    }

    setMessage("Profile settings updated.");
    await refresh();
  }

  return (
    <section className="stack">
      <header>
        <h1>Settings</h1>
        <p>BYOK provider controls, model defaults, privacy mode, retention policy, and Ollama diagnostics.</p>
      </header>

      <section className="panel" style={{ padding: "1rem" }}>
        <h2>Provider Key Input</h2>
        <div className="chat-input">
          <input
            value={keyInput}
            onChange={(event) => setKeyInput(event.target.value)}
            placeholder="Paste key (stored encrypted in backend)"
            aria-label="provider key"
          />
          <input
            value={modelInput}
            onChange={(event) => setModelInput(event.target.value)}
            placeholder="Optional default model"
            aria-label="default model"
          />
        </div>
      </section>

      <section className="panel stack" style={{ padding: "1rem" }}>
        <h2>Ollama Runtime</h2>

        <label className="stack">
          Ollama Base URL
          <input
            value={profile.ollama_base_url}
            onChange={(event) => setProfile((prev) => ({ ...prev, ollama_base_url: event.target.value }))}
            placeholder="http://localhost:11434"
          />
        </label>

        <label className="stack">
          Installed Model
          <select
            value={profile.default_model}
            onChange={(event) => setProfile((prev) => ({ ...prev, default_model: event.target.value }))}
          >
            {ollamaModels.length === 0 ? (
              <option value={profile.default_model}>{profile.default_model}</option>
            ) : (
              ollamaModels.map((model) => (
                <option key={model.name} value={model.name}>
                  {model.name}
                </option>
              ))
            )}
          </select>
        </label>

        <div className="chat-input">
          <button type="button" onClick={() => loadModels().catch(() => setMessage("Failed to refresh models."))}>
            Refresh Models
          </button>
          <button type="button" onClick={() => loadDiagnostics().catch(() => setMessage("Failed diagnostics."))}>
            Run Diagnostics
          </button>
        </div>

        <p>
          Diagnostics: {diagnostics?.reachable ? "Reachable" : "Unreachable"} | Active: {diagnostics?.active_model || "-"} | Models: {diagnostics?.models_count ?? 0}
        </p>
        {diagnostics?.last_error ? <p style={{ color: "#ff6f7d" }}>{diagnostics.last_error}</p> : null}
      </section>

      <section className="settings-grid">
        {providers?.providers.map((provider) => (
          <ProviderCard
            key={provider.provider}
            provider={provider}
            onConnect={onConnect}
            onValidate={onValidate}
            onRemove={onRemove}
          />
        ))}
      </section>

      <form className="panel stack" style={{ padding: "1rem" }} onSubmit={onSaveProfile}>
        <h2>Profile Policy</h2>

        <label className="stack">
          Default Provider
          <select
            value={profile.default_provider}
            onChange={(event) =>
              setProfile((prev) => ({ ...prev, default_provider: event.target.value as UserSettings["default_provider"] }))
            }
          >
            <option value="auto">auto</option>
            <option value="ollama">ollama</option>
            <option value="openai">openai</option>
            <option value="anthropic">anthropic</option>
            <option value="huggingface">huggingface</option>
          </select>
        </label>

        <label className="stack">
          Privacy Mode
          <select
            value={profile.privacy_mode}
            onChange={(event) =>
              setProfile((prev) => ({ ...prev, privacy_mode: event.target.value as UserSettings["privacy_mode"] }))
            }
          >
            <option value="standard">standard</option>
            <option value="local_only">local_only</option>
          </select>
        </label>

        <label className="stack">
          Temperature ({profile.temperature.toFixed(2)})
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={profile.temperature}
            onChange={(event) => setProfile((prev) => ({ ...prev, temperature: Number(event.target.value) }))}
          />
        </label>

        <label className="stack">
          Retention Days
          <input
            type="number"
            min={1}
            max={3650}
            value={profile.retention_days}
            onChange={(event) => setProfile((prev) => ({ ...prev, retention_days: Number(event.target.value) }))}
          />
        </label>

        <button type="submit">Save Profile</button>
        <p>{message}</p>
      </form>
    </section>
  );
}
