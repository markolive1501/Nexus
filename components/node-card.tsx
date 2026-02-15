import { MemoryNode } from "@/lib/types";

interface NodeCardProps {
  node: MemoryNode;
}

export function NodeCard({ node }: NodeCardProps): JSX.Element {
  return (
    <article className="node-card">
      <h3>{node.label}</h3>
      <p>{node.type}</p>
      <div className="node-meta">
        <span>Conf: {node.confidence.toFixed(2)}</span>
        <span>Rel: {node.relevance.toFixed(2)}</span>
      </div>
    </article>
  );
}
