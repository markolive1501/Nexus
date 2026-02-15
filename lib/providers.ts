import { Provider } from "@/lib/types";

export function parseProvider(raw: string): Provider | null {
  if (raw === "ollama" || raw === "openai" || raw === "anthropic" || raw === "huggingface") {
    return raw;
  }

  return null;
}
