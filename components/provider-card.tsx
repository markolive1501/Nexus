import { ProviderStatus } from "@/lib/types";

interface ProviderCardProps {
  provider: ProviderStatus;
  onConnect: (provider: ProviderStatus["provider"]) => void;
  onValidate: (provider: ProviderStatus["provider"]) => void;
  onRemove: (provider: ProviderStatus["provider"]) => void;
}

export function ProviderCard({ provider, onConnect, onValidate, onRemove }: ProviderCardProps): JSX.Element {
  return (
    <article className="provider-card">
      <header>
        <h3>{provider.provider}</h3>
        <span className={`status ${provider.status}`}>{provider.status}</span>
      </header>

      <p>Default model: {provider.default_model}</p>
      <p>Fingerprint: {provider.fingerprint_suffix ?? "not connected"}</p>

      <div className="provider-actions">
        <button onClick={() => onConnect(provider.provider)}>Connect Key</button>
        <button onClick={() => onValidate(provider.provider)}>Validate</button>
        <button className="warn" onClick={() => onRemove(provider.provider)}>
          Remove
        </button>
      </div>
    </article>
  );
}
