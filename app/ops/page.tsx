"use client";

import { useEffect, useState } from "react";
import { withUserHeaders } from "@/lib/client-api";

interface OpsMetrics {
  telemetry_count: number;
  audit_count: number;
  users: number;
  avg_latency_ms: number;
}

export default function OpsPage(): JSX.Element {
  const [metrics, setMetrics] = useState<OpsMetrics | null>(null);

  useEffect(() => {
    fetch("/api/v1/ops/metrics", withUserHeaders())
      .then((res) => res.json())
      .then((data: OpsMetrics) => setMetrics(data));
  }, []);

  return (
    <section className="stack">
      <h1>Ops</h1>
      <p>Prototype observability view for telemetry and audit totals.</p>
      <div className="settings-grid">
        <article className="provider-card">
          <h3>Telemetry Events</h3>
          <p>{metrics?.telemetry_count ?? 0}</p>
        </article>
        <article className="provider-card">
          <h3>Audit Events</h3>
          <p>{metrics?.audit_count ?? 0}</p>
        </article>
        <article className="provider-card">
          <h3>Active Tenants</h3>
          <p>{metrics?.users ?? 0}</p>
        </article>
        <article className="provider-card">
          <h3>Average Latency</h3>
          <p>{metrics?.avg_latency_ms ?? 0} ms</p>
        </article>
      </div>
    </section>
  );
}
