"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  SimulationNodeDatum,
} from "d3-force";
import { NodeCard } from "@/components/node-card";
import { withUserHeaders } from "@/lib/client-api";
import { MemoryGraphResponse } from "@/lib/types";

type SimNode = {
  id: string;
  label: string;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
} & SimulationNodeDatum;

type SimLink = {
  source: string | SimNode;
  target: string | SimNode;
};

export default function BrainPage(): JSX.Element {
  const [graph, setGraph] = useState<MemoryGraphResponse>({ nodes: [], edges: [] });
  const [error, setError] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    fetch("/api/v1/memory/graph", withUserHeaders())
      .then((res) => res.json())
      .then((data: MemoryGraphResponse) => setGraph(data))
      .catch(() => setError("Failed to load memory graph."));
  }, []);

  const simData = useMemo(() => {
    return {
      nodes: graph.nodes.map((node) => ({ id: node.id, label: node.label })),
      links: graph.edges.map((edge) => ({ source: edge.source, target: edge.target })),
    };
  }, [graph]);

  useEffect(() => {
    if (!svgRef.current || simData.nodes.length === 0) return;

    const width = svgRef.current.clientWidth;
    const height = svgRef.current.clientHeight;

    const nodes = [...simData.nodes] as SimNode[];
    const links = [...simData.links] as SimLink[];

    const simulation = forceSimulation(nodes)
      .force("charge", forceManyBody().strength(-120))
      .force("center", forceCenter(width / 2, height / 2))
      .force("collide", forceCollide(38))
      .force("link", forceLink(links).id((d) => (d as SimNode).id).distance(110));

    const ctx = svgRef.current;

    const tick = (): void => {
      while (ctx.firstChild) {
        ctx.removeChild(ctx.firstChild);
      }

      links.forEach((link) => {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        const source = link.source as SimNode;
        const target = link.target as SimNode;
        line.setAttribute("x1", String(source.x ?? 0));
        line.setAttribute("y1", String(source.y ?? 0));
        line.setAttribute("x2", String(target.x ?? 0));
        line.setAttribute("y2", String(target.y ?? 0));
        line.setAttribute("stroke", "rgba(118,247,225,0.32)");
        ctx.appendChild(line);
      });

      nodes.forEach((node) => {
        const group = document.createElementNS("http://www.w3.org/2000/svg", "g");

        const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.setAttribute("cx", String(node.x ?? 0));
        circle.setAttribute("cy", String(node.y ?? 0));
        circle.setAttribute("r", "16");
        circle.setAttribute("fill", "rgba(255,203,107,0.82)");

        const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
        text.setAttribute("x", String((node.x ?? 0) + 18));
        text.setAttribute("y", String((node.y ?? 0) + 4));
        text.setAttribute("fill", "#def8f2");
        text.setAttribute("font-size", "12");
        text.textContent = node.label;

        group.appendChild(circle);
        group.appendChild(text);
        ctx.appendChild(group);
      });
    };

    simulation.on("tick", tick);

    return () => {
      simulation.stop();
    };
  }, [simData]);

  return (
    <section>
      <header>
        <h1>Brain</h1>
        <p>Per-user memory graph with relevance-weighted nodes and relationships.</p>
      </header>

      <div className="brain-grid">
        <div className="panel graph-shell">
          {error ? <p>{error}</p> : <svg ref={svgRef} className="graph-board" aria-label="memory graph" />}
        </div>

        <aside className="stack">
          {graph.nodes.map((node) => (
            <NodeCard key={node.id} node={node} />
          ))}
        </aside>
      </div>
    </section>
  );
}
