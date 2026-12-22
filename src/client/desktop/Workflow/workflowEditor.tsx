import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LuBot,
  LuGitBranch,
  LuLayers,
  LuLink2,
  LuMaximize,
  LuPlus,
  LuRotateCcw,
  LuShieldCheck,
  LuSave,
  LuTrash2,
  LuUnlink,
  LuX,
} from "react-icons/lu";
import type {
  WorkflowDocument,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeType,
} from "@vibeharness/agent";

export type WorkflowProfileId = "standard" | "minimal" | "complex" | `custom-${string}`;
type Point = { x: number; y: number };
type DragEdge = {
  readonly edge: WorkflowEdge;
  readonly element: SVGGElement | null;
  ghost?: SVGPathElement;
};
type WorkflowRoleDefinition = {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
  readonly maxTokens: number;
  readonly maxToolCalls: number;
};
type CanvasInteraction = {
  readonly kind: "node" | "pan";
  readonly pointerId: number;
  readonly startClient: Point;
  readonly origin: Point;
  readonly zoom: number;
  readonly nodeId?: string;
  readonly nodeElement?: HTMLDivElement;
  readonly edges: DragEdge[];
  moved: boolean;
  x: number;
  y: number;
};

const nodeSize = { width: 288, height: 80 };
const minZoom = 0.35;
const maxZoom = 2;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value;
}

function connectType(source: WorkflowNode, target: WorkflowNode): string {
  if (source.type === "agent" && target.type === "tier") return "agent-tier";
  if (source.type === "agent" && target.type === "role") return "agent-role";
  if (source.type === "tier" && target.type === "gate") return "tier-gate";
  if (source.type === "gate" && target.type === "role") return "gate-role";
  if (source.type === "role" && target.type === "role") return "role-delegation";
  return "flow";
}

function addNode(document: WorkflowDocument, type: WorkflowNodeType): WorkflowNode {
  const base = type === "agent" ? "main" : type === "tier" ? "T3" : type === "gate" ? "G7" : "custom";
  let index = 1;
  let id = base === "main" ? base : `${base}-${index}`;
  while (document.nodes.some((node) => node.id === id)) id = `${base}-${++index}`;
  const name = type === "agent" ? "新 Agent" : type === "tier" ? "新任务层级" : type === "gate" ? "新门禁" : "新角色";
  return {
    id,
    type,
    data: {
      id,
      name,
      ...(type === "role" ? { role: "general" } : {}),
    },
    position: { x: 80 + (document.nodes.length % 3) * 300, y: 80 + document.nodes.length * 24 },
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function workflowEdgePath(
  edge: WorkflowEdge,
  nodes: readonly WorkflowNode[],
  movedNodeId?: string,
  movedPosition?: Point,
): string | undefined {
  const fromNode = nodes.find((node) => node.id === edge.source);
  const toNode = nodes.find((node) => node.id === edge.target);
  if (!fromNode || !toNode) return undefined;
  const from = fromNode.id === movedNodeId
    ? movedPosition
    : fromNode.position;
  const to = toNode.id === movedNodeId
    ? movedPosition
    : toNode.position;
  if (!from || !to) return undefined;
  const x1 = from.x + nodeSize.width;
  const y1 = from.y + nodeSize.height / 2;
  const x2 = to.x;
  const y2 = to.y + nodeSize.height / 2;
  const midpoint = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${midpoint} ${y1}, ${midpoint} ${y2}, ${x2} ${y2}`;
}

export function WorkflowEditor({
  profile,
  selectedNodeId,
  onSelectNode,
}: {
  readonly profile: WorkflowProfileId;
  readonly selectedNodeId?: string | null;
  readonly onSelectNode?: (nodeId: string | null) => void;
}) {
  const [document, setDocument] = useState<WorkflowDocument | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [roleToolOptions, setRoleToolOptions] = useState<string[]>([]);
  const [roleDefinitions, setRoleDefinitions] = useState<WorkflowRoleDefinition[]>([]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const ghostEdgesRef = useRef<SVGGElement>(null);
  const edgeElementsRef = useRef(new Map<string, SVGGElement>());
  const interactionRef = useRef<CanvasInteraction | null>(null);
  const suppressNodeClickRef = useRef(false);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);

  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { panRef.current = pan; }, [pan]);

  const fitToNodes = useCallback((nodes: readonly WorkflowNode[]) => {
    const canvas = canvasRef.current;
    if (!canvas || nodes.length === 0) return;
    const positions = nodes.map((node) => node.position ?? { x: 0, y: 0 });
    const minX = Math.min(...positions.map((position) => position.x));
    const minY = Math.min(...positions.map((position) => position.y));
    const maxX = Math.max(...positions.map((position) => position.x + nodeSize.width));
    const maxY = Math.max(...positions.map((position) => position.y + nodeSize.height));
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);
    const padding = 64;
    const nextZoom = clamp(
      Math.min(
        (canvas.clientWidth - padding * 2) / width,
        (canvas.clientHeight - padding * 2) / height,
      ),
      minZoom,
      1.15,
    );
    const nextPan = {
      x: (canvas.clientWidth - width * nextZoom) / 2 - minX * nextZoom,
      y: (canvas.clientHeight - height * nextZoom) / 2 - minY * nextZoom,
    };
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  }, []);

  const load = useCallback(async (nextProfile: WorkflowProfileId) => {
    setBusy(true);
    try {
      const result = await request<{ document: WorkflowDocument }>(`/api/workflow?profile=${nextProfile}`);
      setDocument(result.document);
      const rootAgent = result.document.nodes.find((node) => node.type === "agent");
      setSelected(rootAgent ? [rootAgent.id] : []);
      setConnectFrom(null);
      onSelectNode?.(rootAgent?.id ?? null);
      setDirty(false);
      requestAnimationFrame(() => fitToNodes(result.document.nodes));
      setError("");
      setStatus("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [fitToNodes, onSelectNode]);

  useEffect(() => {
    if (selectedNodeId === undefined) return;
    setSelected(selectedNodeId ? [selectedNodeId] : []);
  }, [selectedNodeId]);

  useEffect(() => { void load(profile); }, [load, profile]);

  useEffect(() => {
    let current = true;
    void request<{ roles: WorkflowRoleDefinition[] }>("/api/workflow/roles")
      .then(({ roles }) => {
        if (current) setRoleDefinitions(roles);
      })
      .catch((cause) => {
        if (current) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = canvas.getBoundingClientRect();
      const point = {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      };
      const currentZoom = zoomRef.current;
      const nextZoom = clamp(
        currentZoom * Math.exp(-event.deltaY * 0.0015),
        minZoom,
        maxZoom,
      );
      if (nextZoom === currentZoom) return;
      const currentPan = panRef.current;
      const nextPan = {
        x: point.x - ((point.x - currentPan.x) / currentZoom) * nextZoom,
        y: point.y - ((point.y - currentPan.y) / currentZoom) * nextZoom,
      };
      zoomRef.current = nextZoom;
      panRef.current = nextPan;
      setZoom(nextZoom);
      setPan(nextPan);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  const selectedNodes = useMemo(
    () => document?.nodes.filter((node) => selected.includes(node.id)) ?? [],
    [document, selected],
  );
  const selectedNode = selectedNodes.length === 1 ? selectedNodes[0] : undefined;
  const selectedRoleId = selectedNode?.type === "role"
    ? selectedNode.data.role ?? "general"
    : undefined;
  const selectedRoleDefinition = selectedRoleId
    ? roleDefinitions.find((role) => role.id === selectedRoleId)
    : undefined;
  useEffect(() => {
    if (selectedNode?.type !== "role" && selectedNode?.type !== "agent") {
      setRoleToolOptions([]);
      return;
    }
    let cancelled = false;
    const role = selectedNode.type === "agent"
      ? "root"
      : selectedNode.data.role ?? selectedNode.id;
    void request<{ tools: string[] }>(`/api/workflow/tools?role=${encodeURIComponent(role)}`)
      .then((result) => {
        if (!cancelled) setRoleToolOptions(result.tools);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { cancelled = true; };
  }, [selectedNode?.data.role, selectedNode?.id, selectedNode?.type]);
  const selectedEdge = useMemo(() => {
    if (!document || !selected[0]?.startsWith("edge:")) return undefined;
    const edgeId = selected[0].slice("edge:".length);
    return document.edges.find((edge) => edge.id === edgeId);
  }, [document, selected]);
  const selectedGateCloser = useMemo(() => {
    if (!document || selectedNode?.type !== "gate") return "";
    return document.edges.find((edge) =>
      edge.type === "gate-role" && edge.source === selectedNode.id,
    )?.target ?? "";
  }, [document, selectedNode]);
  const selectedTierGates = useMemo(() => {
    if (!document || selectedNode?.type !== "tier") return [];
    return document.edges
      .filter((edge) => edge.type === "tier-gate" && edge.source === selectedNode.id)
      .sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
  }, [document, selectedNode]);
  const roleOrdinals = useMemo(() => {
    const roles = document?.nodes.filter((node) => node.type === "role") ?? [];
    const counts = new Map<string, number>();
    for (const node of roles) {
      const role = node.data.role ?? node.id;
      counts.set(role, (counts.get(role) ?? 0) + 1);
    }
    const ordinals = new Map<string, { index: number; count: number }>();
    const indices = new Map<string, number>();
    for (const node of roles) {
      const role = node.data.role ?? node.id;
      const index = (indices.get(role) ?? 0) + 1;
      indices.set(role, index);
      ordinals.set(node.id, { index, count: counts.get(role) ?? 1 });
    }
    return ordinals;
  }, [document]);

  const updateNode = (id: string, patch: Partial<WorkflowNode["data"]>) => {
    setDocument((current) => current && ({
      ...current,
      nodes: current.nodes.map((node) => node.id === id
        ? { ...node, data: { ...node.data, ...patch } }
        : node),
    }));
    markDirty();
  };

  const markDirty = () => {
    setDirty(true);
    setStatus("");
  };

  const bindGateRole = (gateId: string, roleId: string | undefined) => {
    setDocument((current) => {
      if (!current) return current;
      const edges = current.edges.filter((edge) =>
        edge.type !== "gate-role" || edge.source !== gateId,
      );
      if (!roleId) return { ...current, edges };
      return {
        ...current,
        edges: [...edges, {
          id: `edge-${crypto.randomUUID()}`,
          source: gateId,
          target: roleId,
          type: "gate-role",
        }],
      };
    });
    markDirty();
  };

  const toggleTierGate = (tierId: string, gateId: string) => {
    setDocument((current) => {
      if (!current) return current;
      const existing = current.edges.find((edge) =>
        edge.type === "tier-gate"
        && edge.source === tierId
        && edge.target === gateId,
      );
      if (existing) {
        return {
          ...current,
          edges: current.edges.filter((edge) => edge !== existing),
        };
      }
      const order = Math.max(0, ...current.edges
        .filter((edge) => edge.type === "tier-gate" && edge.source === tierId)
        .map((edge) => edge.order ?? 0)) + 1;
      return {
        ...current,
        edges: [...current.edges, {
          id: `edge-${crypto.randomUUID()}`,
          source: tierId,
          target: gateId,
          type: "tier-gate",
          order,
        }],
      };
    });
    markDirty();
  };

  const renameNode = (nodeId: string, value: string) => {
    const nextId = value.trim();
    if (!document || !nextId || nextId === nodeId) return;
    if (document.nodes.some((node) => node.id === nextId)) {
      setError(`节点 ID “${nextId}”已存在。`);
      return;
    }
    setDocument({
      ...document,
      nodes: document.nodes.map((node) => node.id === nodeId
        ? { ...node, id: nextId, data: { ...node.data, id: nextId } }
        : node),
      edges: document.edges.map((edge) => ({
        ...edge,
        source: edge.source === nodeId ? nextId : edge.source,
        target: edge.target === nodeId ? nextId : edge.target,
      })),
    });
    setSelected((current) => current.map((id) => id === nodeId ? nextId : id));
    if (selectedNode?.type === "agent") onSelectNode?.(nextId);
    setError("");
    markDirty();
  };

  const add = (type: WorkflowNodeType) => {
    if (!document) return;
    const created = addNode(document, type);
    const canvas = canvasRef.current;
    const center = {
      x: ((canvas?.clientWidth ?? 800) / 2 - pan.x) / zoom,
      y: ((canvas?.clientHeight ?? 500) / 2 - pan.y) / zoom,
    };
    const node = {
      ...created,
      position: {
        x: Math.round(center.x - nodeSize.width / 2 + document.nodes.length * 18),
        y: Math.round(center.y - nodeSize.height / 2 + document.nodes.length * 14),
      },
    };
    setDocument({ ...document, nodes: [...document.nodes, node] });
    setSelected([node.id]);
    onSelectNode?.(node.id);
    markDirty();
  };

  const removeSelected = () => {
    if (!document || selected.length === 0) return;
    setDocument({
      ...document,
      nodes: document.nodes.filter((node) => !selected.includes(node.id)),
      edges: document.edges.filter((edge) => !selected.includes(edge.source) && !selected.includes(edge.target)),
    });
    setSelected([]);
    onSelectNode?.(null);
    markDirty();
  };

  const save = async () => {
    if (!document) return;
    setBusy(true);
    try {
      const result = await request<{
        document: WorkflowDocument;
        updatedSessions?: number;
        deferredSessions?: number;
      }>(`/api/workflow?profile=${profile}`, {
        method: "PUT",
        body: JSON.stringify(document),
      });
      setDocument(result.document);
      setError("");
      setDirty(false);
      const deferred = result.deferredSessions ?? 0;
      const updated = result.updatedSessions ?? 0;
      setStatus([
        "工作流已保存",
        updated > 0 ? `已立即更新 ${updated} 个空闲会话` : "新会话将使用更新后的配置",
        ...(deferred > 0 ? [`${deferred} 个活动回合结束后应用更新`] : []),
      ].join("；") + "。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setStatus("");
    } finally {
      setBusy(false);
    }
  };

  const resetToSeed = async () => {
    if (profile.startsWith("custom-")) return;
    setBusy(true);
    try {
      const result = await request<{ document: WorkflowDocument }>(
        `/api/workflow?profile=${encodeURIComponent(profile)}&seed=true`,
      );
      setDocument(result.document);
      setSelected([]);
      setConnectFrom(null);
      onSelectNode?.(null);
      setDirty(true);
      requestAnimationFrame(() => fitToNodes(result.document.nodes));
      setError("");
      setStatus("已恢复内置模板，点击保存后生效。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setStatus("");
    } finally {
      setBusy(false);
    }
  };

  const beginPan = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest(".mc-workflow-node")) return;
    if (connectFrom) setConnectFrom(null);
    const canvas = event.currentTarget;
    canvas.setPointerCapture(event.pointerId);
    interactionRef.current = {
      kind: "pan",
      pointerId: event.pointerId,
      startClient: { x: event.clientX, y: event.clientY },
      origin: panRef.current,
      zoom: zoomRef.current,
      edges: [],
      moved: false,
      x: panRef.current.x,
      y: panRef.current.y,
    };
  };

  const startDrag = (event: React.PointerEvent<HTMLDivElement>, node: WorkflowNode) => {
    event.stopPropagation();
    const canvas = canvasRef.current;
    if (!canvas || !document) return;
    const origin = node.position ?? { x: 0, y: 0 };
    canvas.setPointerCapture(event.pointerId);
    interactionRef.current = {
      kind: "node",
      pointerId: event.pointerId,
      startClient: { x: event.clientX, y: event.clientY },
      origin,
      zoom: zoomRef.current,
      nodeId: node.id,
      nodeElement: event.currentTarget,
      edges: document.edges
        .filter((edge) => edge.source === node.id || edge.target === node.id)
        .map((edge) => ({
          edge,
          element: edgeElementsRef.current.get(edge.id) ?? null,
        })),
      moved: false,
      x: origin.x,
      y: origin.y,
    };
  };

  const applyViewportDom = (nextPan: Point, nextZoom = zoomRef.current) => {
    if (worldRef.current) {
      worldRef.current.style.transform =
        `translate(${nextPan.x}px, ${nextPan.y}px) scale(${nextZoom})`;
    }
    if (canvasRef.current) {
      canvasRef.current.style.backgroundPosition = `${nextPan.x}px ${nextPan.y}px`;
    }
  };

  const beginGhostDrag = (interaction: CanvasInteraction) => {
    const svg = ghostEdgesRef.current;
    const canvas = canvasRef.current;
    if (!svg || !canvas || interaction.edges.some((item) => item.ghost)) return;
    svg.replaceChildren();
    for (const item of interaction.edges) {
      if (item.element) item.element.style.visibility = "hidden";
      const path = canvas.ownerDocument.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", item.edge.type === "tier-gate"
        ? "var(--fg)"
        : "var(--fg-subtle)");
      path.setAttribute("stroke-width", "1.5");
      path.setAttribute("opacity", "0.7");
      path.setAttribute("marker-end", "url(#workflow-arrow)");
      svg.appendChild(path);
      item.ghost = path;
    }
  };

  const moveInteraction = (event: React.PointerEvent<HTMLDivElement>) => {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;
    const dx = event.clientX - interaction.startClient.x;
    const dy = event.clientY - interaction.startClient.y;
    if (!interaction.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    interaction.moved = true;

    if (interaction.kind === "pan") {
      interaction.x = interaction.origin.x + dx;
      interaction.y = interaction.origin.y + dy;
      const nextPan = { x: interaction.x, y: interaction.y };
      panRef.current = nextPan;
      applyViewportDom(nextPan);
      return;
    }

    const position = {
      x: Math.round(interaction.origin.x + dx / interaction.zoom),
      y: Math.round(interaction.origin.y + dy / interaction.zoom),
    };
    interaction.x = position.x;
    interaction.y = position.y;
    beginGhostDrag(interaction);
    interaction.nodeElement?.style.setProperty(
      "transform",
      `translate(${position.x - interaction.origin.x}px, ${position.y - interaction.origin.y}px)`,
    );
    for (const item of interaction.edges) {
      const path = item.ghost;
      if (!path || !document) continue;
      const geometry = workflowEdgePath(item.edge, document.nodes, interaction.nodeId, position);
      if (geometry) path.setAttribute("d", geometry);
    }
  };

  const finishInteraction = (event: React.PointerEvent<HTMLDivElement>) => {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;
    interactionRef.current = null;
    const canvas = canvasRef.current;
    if (canvas?.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }

    if (interaction.kind === "pan") {
      if (interaction.moved) {
        const nextPan = { x: interaction.x, y: interaction.y };
        panRef.current = nextPan;
        setPan(nextPan);
      }
      return;
    }

    interaction.nodeElement?.style.removeProperty("transform");
    for (const item of interaction.edges) {
      if (item.element) item.element.style.visibility = "";
    }
    ghostEdgesRef.current?.replaceChildren();
    if (!interaction.moved || !interaction.nodeId) return;
    suppressNodeClickRef.current = true;
    window.setTimeout(() => {
      suppressNodeClickRef.current = false;
    }, 0);
    setDocument((current) => current && ({
      ...current,
      nodes: current.nodes.map((node) => node.id === interaction.nodeId
        ? { ...node, position: { x: interaction.x, y: interaction.y } }
        : node),
    }));
    setSelected([interaction.nodeId]);
    onSelectNode?.(interaction.nodeId);
    markDirty();
  };

  const toggleSelected = (id: string, multi: boolean) => {
    if (connectFrom && connectFrom !== id && document) {
      const source = document.nodes.find((node) => node.id === connectFrom);
      const target = document.nodes.find((node) => node.id === id);
      setConnectFrom(null);
      if (source && target && !document.edges.some((edge) =>
        edge.source === source.id && edge.target === target.id)) {
        const type = connectType(source, target);
        setDocument({
          ...document,
          edges: [...document.edges, {
            id: `edge-${crypto.randomUUID()}`,
            source: source.id,
            target: target.id,
            type,
            ...(type === "tier-gate" ? {
              order: document.edges.filter((edge) =>
                edge.source === source.id && edge.type === "tier-gate").length + 1,
            } : {}),
          }],
        });
        markDirty();
      }
      setSelected([id]);
      onSelectNode?.(id);
      return;
    }
    setSelected((current) => multi
      ? current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
      : [id]);
    onSelectNode?.(id);
  };

  return <section className="mc-workflow-editor">
    <header className="mc-workflow-editor__header">
      <div>
        <span className="inspector-eyebrow">WORKFLOW GRAPH</span>
        <h2><LuGitBranch size={18} />可编辑 Agent 工作流</h2>
        <p>节点定义 Agent、任务层级、门禁和角色；边定义委派、门禁顺序与角色绑定。</p>
      </div>
      <div className="mc-workflow-editor__actions">
        <button
          className="btn-primary"
          data-dirty={dirty}
          onClick={() => void save()}
          disabled={!document || busy}
        >
          <LuSave size={14} />{busy ? "保存中…" : "保存工作流"}
        </button>
      </div>
    </header>
    {error && <p className="git-error">{error}</p>}
    {(status || dirty) && <p
      className="mc-architecture-view__status"
      data-dirty={dirty && !status}
      role="status"
    >
      {status || "工作流有未保存的更改。"}
    </p>}
    <div className="mc-workflow-editor__toolbar">
      <span>添加节点</span>
      {(["agent", "tier", "gate", "role"] as const).map((type) => <button className="btn-quiet" key={type} onClick={() => add(type)} disabled={!document || busy}>
        <LuPlus size={13} />{({ agent: "Agent", tier: "层级", gate: "门禁", role: "角色" })[type]}
      </button>)}
      <button
        className="btn-quiet"
        data-active={connectFrom !== null}
        onClick={() => {
          const source = selectedNodes.length === 1 ? selectedNodes[0] : undefined;
          if (!connectFrom && source) setConnectFrom(source.id);
          else setConnectFrom(null);
        }}
        disabled={!connectFrom && selectedNodes.length !== 1}
      >
        {connectFrom ? <LuUnlink size={13} /> : <LuLink2 size={13} />}
        {connectFrom ? "取消连线" : "连接节点"}
      </button>
      <button className="btn-quiet" onClick={removeSelected} disabled={!selected.length}><LuTrash2 size={13} />删除所选</button>
      <button className="btn-quiet" onClick={() => document && fitToNodes(document.nodes)} disabled={!document}>
        <LuMaximize size={13} />适配画布
      </button>
      <button
        className="btn-quiet"
        onClick={() => void resetToSeed()}
        disabled={!document || busy || profile.startsWith("custom-")}
        title={profile.startsWith("custom-")
          ? "自定义工作流没有内置模板"
          : "恢复该内置工作流模板"}
      >
        <LuRotateCcw size={13} />恢复默认
      </button>
      <label className="mc-workflow-editor__zoom">
        {Math.round(zoom * 100)}%
        <input
          type="range"
          min={minZoom}
          max={maxZoom}
          step="0.01"
          value={zoom}
          aria-label="画布缩放"
          onChange={(event) => setZoom(Number(event.target.value))}
        />
      </label>
    </div>
    <div className="mc-workflow-editor__body">
      <div
        ref={canvasRef}
        className="mc-workflow-canvas"
        data-connecting={connectFrom !== null}
        style={{
          backgroundPosition: `${pan.x}px ${pan.y}px`,
          backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
        }}
        onPointerDown={beginPan}
        onPointerMove={moveInteraction}
        onPointerUp={finishInteraction}
        onPointerCancel={finishInteraction}
      >
        {document && <div
          className="mc-workflow-canvas__world"
          ref={worldRef}
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          <svg className="mc-workflow-canvas__edges" width="3200" height="2400" aria-label="工作流连接">
            <defs><marker id="workflow-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" /></marker></defs>
            {document.edges.map((edge) => {
              const from = document.nodes.find((node) => node.id === edge.source)?.position;
              const to = document.nodes.find((node) => node.id === edge.target)?.position;
              if (!from || !to) return null;
              const x1 = from.x + nodeSize.width;
              const y1 = from.y + nodeSize.height / 2;
              const x2 = to.x;
              const y2 = to.y + nodeSize.height / 2;
              const mid = (x1 + x2) / 2;
              const edgeLabel = edge.type === "agent-tier"
                ? "admit"
                : edge.type === "agent-role"
                  ? "task"
                  : edge.type === "gate-role"
                    ? "close"
                    : undefined;
              return <g
                className="mc-workflow-edge"
                key={edge.id}
                ref={(element) => {
                  if (element) edgeElementsRef.current.set(edge.id, element);
                  else edgeElementsRef.current.delete(edge.id);
                }}
                data-selected={selected[0] === `edge:${edge.id}`}
                onClick={(event) => {
                event.stopPropagation();
                setSelected([`edge:${edge.id}`]);
                onSelectNode?.(null);
              }}>
                <path d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`} markerEnd="url(#workflow-arrow)" />
                {edge.order !== undefined || edgeLabel
                  ? <text x={mid} y={(y1 + y2) / 2 - 4}>{edge.order ?? edgeLabel}</text>
                  : null}
              </g>;
            })}
            <g ref={ghostEdgesRef} className="mc-workflow-canvas__ghost-edges" />
          </svg>
          {document.nodes.map((node) => {
            const Icon = node.type === "agent" || node.type === "role"
              ? LuBot
              : node.type === "tier"
                ? LuLayers
                : LuShieldCheck;
            const ordinal = node.type === "role"
              ? roleOrdinals.get(node.id)
              : undefined;
            const roleName = node.data.role ?? node.id;
            const typeLabel = {
              agent: "Agent",
              tier: "层级",
              gate: "门禁",
              role: "角色",
            }[node.type];
            const description = node.data.description
              || node.data.invariant
              || (node.type === "role" ? roleName : "");
            const terminalTier = node.type === "tier"
              && !document.edges.some((edge) =>
                edge.type === "tier-gate" && edge.source === node.id,
              );

            return <div
              key={node.id}
              className="mc-workflow-node"
              data-type={node.type}
              data-selected={selected.includes(node.id)}
              data-connecting={connectFrom === node.id}
              style={{ left: node.position?.x ?? 0, top: node.position?.y ?? 0 }}
              onPointerDown={(event) => startDrag(event, node)}
              onClick={(event) => {
                if (suppressNodeClickRef.current) {
                  suppressNodeClickRef.current = false;
                  return;
                }
                toggleSelected(node.id, event.shiftKey);
              }}
            >
              <span className="mc-workflow-node__icon"><Icon size={15} /></span>
              <span className="mc-workflow-node__body">
                <span className="mc-workflow-node__line">
                  <strong>{node.data.name}{ordinal && ordinal.count > 1
                    ? ` ${ordinal.index}`
                    : ""}</strong>
                  <small>{node.type === "role"
                    ? `${roleName}${ordinal && ordinal.count > 1
                      ? ` · ${ordinal.index}`
                      : ""}`
                    : node.id}</small>
                  <span className="mc-workflow-node__chip" data-kind={node.type}>
                    {terminalTier ? "直通层级" : typeLabel}
                  </span>
                </span>
                <span className="mc-workflow-node__description">
                  {description || typeLabel}
                </span>
                {node.type === "gate" && node.data.onFail
                  ? <span className="mc-workflow-node__on-fail">
                    {node.data.onFail}
                  </span>
                  : null}
              </span>
            </div>;
          })}
        </div>}
      </div>
      {(selectedNode || selectedEdge) && <aside
        className="mc-workflow-inspector"
        aria-label="工作流节点设置"
      >
        <header className="mc-workflow-inspector__header">
          <div>
            <strong>{selectedNode?.data.name ?? "工作流连接"}</strong>
            <small>{selectedNode
              ? `${selectedNode.type} · ${selectedNode.id}`
              : `连接 · ${selectedEdge?.type ?? "flow"}`}</small>
          </div>
          <button
            className="mc-workflow-inspector__close"
            type="button"
            aria-label="关闭工作流设置"
            onClick={() => {
              setSelected([]);
              onSelectNode?.(null);
            }}
          >
            <LuX size={15} />
          </button>
        </header>
        {selectedNode ? <>
          <label>名称<input value={selectedNode.data.name} onChange={(event) => updateNode(selectedNode.id, { name: event.target.value })} /></label>
          {(selectedNode.type === "agent" || selectedNode.type === "tier") && <label>
            节点 ID
            <input
              value={selectedNode.id}
              onChange={(event) => renameNode(selectedNode.id, event.target.value)}
            />
          </label>}
          <label>描述<textarea rows={3} value={selectedNode.data.description ?? ""} onChange={(event) => updateNode(selectedNode.id, { description: event.target.value })} /></label>
          {selectedNode.type === "gate" && <>
            <label>负责关闭门禁的角色
              <select
                value={selectedGateCloser}
                onChange={(event) => bindGateRole(
                  selectedNode.id,
                  event.target.value || undefined,
                )}
              >
                <option value="">未绑定</option>
                {document?.nodes.filter((node) => node.type === "role").map((node) => (
                  <option key={node.id} value={node.id}>
                    {node.data.role ?? node.id} · {node.data.name}
                  </option>
                ))}
              </select>
            </label>
            <label>失败策略
              <select
                value={selectedNode.data.onFail ?? ""}
                onChange={(event) => updateNode(selectedNode.id, {
                  onFail: event.target.value
                    ? event.target.value as "block" | `loop-to:${string}`
                    : undefined,
                })}
              >
                <option value="">返工当前层级</option>
                <option value="block">阻断</option>
                {document?.nodes
                  .filter((node) => node.type === "gate" && node.id !== selectedNode.id)
                  .map((node) => (
                    <option key={node.id} value={`loop-to:${node.id}`}>
                      回到 {node.data.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>不变量<textarea rows={3} value={selectedNode.data.invariant ?? ""} onChange={(event) => updateNode(selectedNode.id, { invariant: event.target.value })} /></label>
          </>}
          {selectedNode.type === "agent" && <>
            <div className="mc-workflow-role-tools">
              <strong>委派边界</strong>
              <label>最大委派深度
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxDepth === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxDepth: event.target.checked ? null : 2,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={0}
                  disabled={selectedNode.data.maxDepth === null}
                  value={selectedNode.data.maxDepth ?? 2}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxDepth: Number.isSafeInteger(Number(event.target.value))
                      ? Math.max(0, Number(event.target.value))
                      : selectedNode.data.maxDepth,
                  })}
                />
              </label>
              <label>每个 Agent 最多创建的子任务
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxChildrenPerRun === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxChildrenPerRun: event.target.checked ? null : 5,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={0}
                  disabled={selectedNode.data.maxChildrenPerRun === null}
                  value={selectedNode.data.maxChildrenPerRun ?? 5}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxChildrenPerRun: Number.isSafeInteger(Number(event.target.value))
                      ? Math.max(0, Number(event.target.value))
                      : selectedNode.data.maxChildrenPerRun,
                  })}
                />
              </label>
              <label>并行后台子 Agent 数
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxBackgroundSubagents === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxBackgroundSubagents: event.target.checked ? null : 4,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={0}
                  disabled={selectedNode.data.maxBackgroundSubagents === null}
                  value={selectedNode.data.maxBackgroundSubagents ?? 4}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 0) {
                      updateNode(selectedNode.id, { maxBackgroundSubagents: value });
                    }
                  }}
                />
              </label>
              <label>并行工具调用数
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxParallelToolCalls === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxParallelToolCalls: event.target.checked ? null : 2,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={1}
                  disabled={selectedNode.data.maxParallelToolCalls === null}
                  value={selectedNode.data.maxParallelToolCalls ?? 2}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 1) {
                      updateNode(selectedNode.id, { maxParallelToolCalls: value });
                    }
                  }}
                />
              </label>
              <label>单轮最大思考迭代（0 表示不限制）
                <input
                  type="number"
                  min={0}
                  value={selectedNode.data.maxIterations ?? 0}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 0) {
                      updateNode(selectedNode.id, { maxIterations: value });
                    }
                  }}
                />
              </label>
              <label>T2 最大并行车道数
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxWorkflowLanes === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxWorkflowLanes: event.target.checked ? null : 6,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={1}
                  disabled={selectedNode.data.maxWorkflowLanes === null}
                  value={selectedNode.data.maxWorkflowLanes ?? 6}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 1) {
                      updateNode(selectedNode.id, { maxWorkflowLanes: value });
                    }
                  }}
                />
              </label>
              <label>门禁最大返工次数
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxWorkflowRepairs === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxWorkflowRepairs: event.target.checked ? null : 3,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={0}
                  disabled={selectedNode.data.maxWorkflowRepairs === null}
                  value={selectedNode.data.maxWorkflowRepairs ?? 3}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 0) {
                      updateNode(selectedNode.id, { maxWorkflowRepairs: value });
                    }
                  }}
                />
              </label>
              <label>单轮 Token 上限
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxTokens === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxTokens: event.target.checked ? null : 100_000,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={1_000}
                  step={1_000}
                  disabled={selectedNode.data.maxTokens === null}
                  value={selectedNode.data.maxTokens ?? 100_000}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 1_000) {
                      updateNode(selectedNode.id, { maxTokens: value });
                    }
                  }}
                />
              </label>
              <label>单轮工具调用上限
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxToolCalls === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxToolCalls: event.target.checked ? null : 100,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={1}
                  disabled={selectedNode.data.maxToolCalls === null}
                  value={selectedNode.data.maxToolCalls ?? 100}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 1) {
                      updateNode(selectedNode.id, { maxToolCalls: value });
                    }
                  }}
                />
              </label>
              <label>单轮最长时长（分钟）
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.deadlineMs === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    deadlineMs: event.target.checked ? null : 30 * 60_000,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={1}
                  disabled={selectedNode.data.deadlineMs === null}
                  value={Math.round((selectedNode.data.deadlineMs ?? 30 * 60_000) / 60_000)}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 1) {
                      updateNode(selectedNode.id, { deadlineMs: value * 60_000 });
                    }
                  }}
                />
              </label>
              <small>思考迭代数设为 0 表示不限制。数值预算可勾选“不限制”；仍可随时停止 Agent。</small>
              <small>委派深度和每轮子任务数设为 0 会禁用委派；后台并发数设为 0 会禁用后台任务。勾选“不限制”取消数量限制。</small>
            </div>
            <label>系统提示词
              <textarea
                rows={8}
                maxLength={20_000}
                placeholder="留空时使用 ReAct Loop 的默认提示词。"
                value={selectedNode.data.systemPrompt ?? ""}
                onChange={(event) => updateNode(selectedNode.id, {
                  systemPrompt: event.target.value || undefined,
                })}
              />
            </label>
            <div className="mc-workflow-role-tools">
              <div className="mc-workflow-role-tools__heading">
                <span>主 Agent 可用工具</span>
                <div>
                  <button onClick={() => updateNode(selectedNode.id, { tools: roleToolOptions.filter((tool) => tool !== "task" && tool !== "admit") })}>
                    全选
                  </button>
                  <button onClick={() => updateNode(selectedNode.id, { tools: [] })}>
                    清空
                  </button>
                  <button onClick={() => updateNode(selectedNode.id, { tools: undefined })}>
                    恢复默认
                  </button>
                </div>
              </div>
              <div className="mc-workflow-role-tools__list">
                {roleToolOptions.filter((tool) => tool !== "task" && tool !== "admit").map((tool) => {
                  const selectedTools = selectedNode.data.tools
                    ?? roleToolOptions.filter((name) => name !== "task" && name !== "admit");
                  const enabled = selectedTools.includes(tool);
                  return <button
                    className="mc-workflow-role-tools__chip"
                    data-on={enabled}
                    key={tool}
                    onClick={() => updateNode(selectedNode.id, {
                      tools: enabled
                        ? selectedTools.filter((item) => item !== tool)
                        : [...selectedTools, tool],
                    })}
                  >{tool}</button>;
                })}
              </div>
              <small>留空表示跟随全部已注册工具；`task` 和 `admit` 是固定工作流通道。</small>
            </div>
          </>}
          {selectedNode.type === "role" && <>
            <label>角色类型
              <select
                value={selectedRoleId}
                onChange={(event) => updateNode(selectedNode.id, { role: event.target.value })}
              >
                {selectedRoleId && !selectedRoleDefinition && <option value={selectedRoleId}>
                  {selectedRoleId}（未注册）
                </option>}
                {roleDefinitions.map((role) => <option key={role.id} value={role.id}>
                  {role.name} · {role.id}
                </option>)}
              </select>
            </label>
            <div className="mc-workflow-role-tools">
              <strong>子 Agent 预算</strong>
              <label>最大思考迭代（0 表示不限制）
                <input
                  type="number"
                  min={0}
                  value={selectedNode.data.maxIterations ?? 0}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 0) {
                      updateNode(selectedNode.id, { maxIterations: value });
                    }
                  }}
                />
                <button
                  type="button"
                  className="mc-workflow-role-tools__reset"
                  onClick={() => updateNode(selectedNode.id, { maxIterations: undefined })}
                >恢复默认</button>
              </label>
              <label>最大 Token
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxTokens === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxTokens: event.target.checked ? null : 20_000,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={1_000}
                  step={1_000}
                  disabled={selectedNode.data.maxTokens === null}
                  value={selectedNode.data.maxTokens ?? 20_000}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 1_000) {
                      updateNode(selectedNode.id, { maxTokens: value });
                    }
                  }}
                />
              </label>
              <label>最大工具调用
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.maxToolCalls === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    maxToolCalls: event.target.checked ? null : 16,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={1}
                  disabled={selectedNode.data.maxToolCalls === null}
                  value={selectedNode.data.maxToolCalls ?? 16}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 1) {
                      updateNode(selectedNode.id, { maxToolCalls: value });
                    }
                  }}
                />
              </label>
              <label>最长运行时间（分钟）
                <span className="mc-workflow-unlimited"><input
                  type="checkbox"
                  checked={selectedNode.data.deadlineMs === null}
                  onChange={(event) => updateNode(selectedNode.id, {
                    deadlineMs: event.target.checked ? null : 5 * 60_000,
                  })}
                />不限制</span>
                <input
                  type="number"
                  min={1}
                  disabled={selectedNode.data.deadlineMs === null}
                  value={Math.round((selectedNode.data.deadlineMs ?? 5 * 60_000) / 60_000)}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isSafeInteger(value) && value >= 1) {
                      updateNode(selectedNode.id, { deadlineMs: value * 60_000 });
                    }
                  }}
                />
              </label>
              <small>保存后这些预算会覆盖该角色默认预算；勾选“不限制”会取消对应预算。</small>
            </div>
            <div className="mc-workflow-role-tools">
              <div className="mc-workflow-role-tools__heading">
                <span>可用工具</span>
                <div>
                  <button onClick={() => updateNode(selectedNode.id, { tools: roleToolOptions })}>全选</button>
                  <button onClick={() => updateNode(selectedNode.id, { tools: [] })}>清空</button>
                  <button onClick={() => updateNode(selectedNode.id, { tools: undefined })}>恢复默认</button>
                </div>
              </div>
              <div className="mc-workflow-role-tools__list">
                {roleToolOptions.map((tool) => {
                  const selectedTools = selectedNode.data.tools ?? roleToolOptions;
                  const enabled = selectedTools.includes(tool);
                  return <button
                    className="mc-workflow-role-tools__chip"
                    data-on={enabled}
                    key={tool}
                    onClick={() => updateNode(selectedNode.id, {
                      tools: enabled
                        ? selectedTools.filter((item) => item !== tool)
                        : [...selectedTools, tool],
                    })}
                  >{tool}</button>;
                })}
              </div>
              <small>{selectedNode.data.tools === undefined
                ? "当前遵循该角色的运行时默认工具。"
                : `已明确配置 ${selectedNode.data.tools.length} 个工具。`}</small>
            </div>
            <label>系统指令
              <span className="mc-workflow-role-tools__heading">
                <span>{selectedNode.data.systemPrompt ? "已覆盖角色默认指令" : "当前显示角色默认指令"}</span>
                <button
                  type="button"
                  disabled={!selectedNode.data.systemPrompt}
                  onClick={() => updateNode(selectedNode.id, { systemPrompt: undefined })}
                >恢复默认</button>
              </span>
              <textarea
                rows={8}
                maxLength={20_000}
                value={selectedNode.data.systemPrompt?.trim()
                  ? selectedNode.data.systemPrompt
                  : selectedRoleDefinition?.instructions ?? ""}
                onChange={(event) => updateNode(selectedNode.id, {
                  systemPrompt: event.target.value === selectedRoleDefinition?.instructions
                    ? undefined
                    : event.target.value,
                })}
              />
            </label>
          </>}
          {selectedNode.type === "tier" && <>
            <label>任务指令<textarea rows={5} value={selectedNode.data.instructions ?? ""} onChange={(event) => updateNode(selectedNode.id, { instructions: event.target.value })} /></label>
            <div className="mc-workflow-role-tools">
              <strong>门禁执行顺序</strong>
              <div className="mc-workflow-role-tools__list">
                {document?.nodes.filter((node) => node.type === "gate").map((gate) => {
                  const enabled = selectedTierGates.some((edge) => edge.target === gate.id);
                  return <button
                    className="mc-workflow-role-tools__chip"
                    data-on={enabled}
                    key={gate.id}
                    type="button"
                    aria-pressed={enabled}
                    onClick={() => toggleTierGate(selectedNode.id, gate.id)}
                  >{gate.data.name}</button>;
                })}
              </div>
              <small>{selectedTierGates.length
                ? `按连接顺序执行：${selectedTierGates.map((edge) =>
                  document?.nodes.find((node) => node.id === edge.target)?.data.name
                    ?? edge.target,
                ).join(" → ")}`
                : "未绑定门禁时，该层级直接通过。"}</small>
            </div>
          </>}
          <button className="btn-quiet" onClick={removeSelected}><LuTrash2 size={13} />删除节点</button>
        </> : selectedEdge ? <>
          <small>连接 · {selectedEdge.type ?? "flow"}</small>
          <label>起点<input value={document?.nodes.find((node) => node.id === selectedEdge.source)?.data.name ?? selectedEdge.source} readOnly /></label>
          <label>终点<input value={document?.nodes.find((node) => node.id === selectedEdge.target)?.data.name ?? selectedEdge.target} readOnly /></label>
          {selectedEdge.type === "tier-gate" && <label>门禁顺序
            <input
              type="number"
              min={1}
              step={1}
              value={selectedEdge.order ?? 1}
              onChange={(event) => {
                const order = Math.max(1, Math.floor(Number(event.target.value) || 1));
                setDocument((current) => current && ({
                  ...current,
                  edges: current.edges.map((edge) => edge.id === selectedEdge.id
                    ? { ...edge, order }
                    : edge),
                }));
                markDirty();
              }}
            />
          </label>}
          <p>连接类型根据起点和终点的节点类型推断。</p>
          <button className="btn-quiet" onClick={() => {
            setDocument((current) => current && ({
              ...current,
              edges: current.edges.filter((edge) => edge.id !== selectedEdge.id),
            }));
            setSelected([]);
            markDirty();
          }}><LuTrash2 size={13} />删除连接</button>
        </> : null}
      </aside>}
      </div>
  </section>;
}
