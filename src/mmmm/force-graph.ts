export type RoomNodeState = 'waiting' | 'active' | 'full' | 'dead';

export interface ForceRoom {
  id: string;
  label: string;
  state: RoomNodeState;
  players: number;
  capacity: number;
  selected?: boolean;
}

export interface ForceLink {
  a: string;
  b: string;
  shared: number;
}

interface Node extends ForceRoom {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

const MIN_GAP = 5;
const REPULSION = 2400;
const CENTER_PULL = 0.0018;
const DAMPING = 0.86;

export class ForceGraph {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly nodes = new Map<string, Node>();
  private links: ForceLink[] = [];
  private frame = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private hovered: string | null = null;
  private readonly resizeObserver: ResizeObserver;
  private readonly reducedMotion: boolean;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onSelect: (roomId: string) => void,
  ) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable.');
    this.ctx = context;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement ?? canvas);
    this.resize();
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('click', this.handleClick);
  }

  destroy(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('click', this.handleClick);
  }

  setData(rooms: ForceRoom[], links: ForceLink[]): void {
    const alive = new Set(rooms.map((room) => room.id));
    for (const id of this.nodes.keys()) {
      if (!alive.has(id)) this.nodes.delete(id);
    }
    for (const room of rooms) {
      const existing = this.nodes.get(room.id);
      const radius = radiusFor(room);
      if (existing) {
        Object.assign(existing, room, { radius });
      } else {
        const angle = Math.random() * Math.PI * 2;
        const distance = 40 + Math.random() * 80;
        this.nodes.set(room.id, {
          ...room,
          radius,
          x: this.width / 2 + Math.cos(angle) * distance,
          y: this.height / 2 + Math.sin(angle) * distance,
          vx: 0,
          vy: 0,
        });
      }
    }
    this.links = links.filter(
      (link) => this.nodes.has(link.a) && this.nodes.has(link.b) && link.a !== link.b,
    );
    if (this.reducedMotion) {
      for (let index = 0; index < 160; index += 1) this.step();
      this.draw();
    } else {
      this.start();
    }
  }

  setSelected(roomId: string | null): void {
    for (const node of this.nodes.values()) {
      node.selected = node.id === roomId;
    }
    this.draw();
  }

  private start(): void {
    if (this.frame || this.reducedMotion || this.disposed) return;
    this.frame = requestAnimationFrame(this.animate);
  }

  private readonly animate = (): void => {
    this.frame = 0;
    if (this.disposed) return;
    this.step();
    this.draw();
    this.frame = requestAnimationFrame(this.animate);
  };

  private resize(): void {
    const rect = (this.canvas.parentElement ?? this.canvas).getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.draw();
  }

  private step(): void {
    const nodes = [...this.nodes.values()];
    if (nodes.length === 0) return;
    const centerX = this.width / 2;
    const centerY = this.height / 2;

    for (let leftIndex = 0; leftIndex < nodes.length; leftIndex += 1) {
      const left = nodes[leftIndex]!;
      for (let rightIndex = leftIndex + 1; rightIndex < nodes.length; rightIndex += 1) {
        const right = nodes[rightIndex]!;
        let dx = right.x - left.x;
        let dy = right.y - left.y;
        let distance = Math.hypot(dx, dy);
        if (distance < 1) {
          dx = Math.random() - 0.5;
          dy = Math.random() - 0.5;
          distance = Math.hypot(dx, dy) || 1;
        }
        const force = REPULSION / (distance * distance);
        const fx = (dx / distance) * force;
        const fy = (dy / distance) * force;
        left.vx -= fx;
        left.vy -= fy;
        right.vx += fx;
        right.vy += fy;
      }
    }

    for (const link of this.links) {
      const left = this.nodes.get(link.a);
      const right = this.nodes.get(link.b);
      if (!left || !right) continue;
      const dx = right.x - left.x;
      const dy = right.y - left.y;
      const distance = Math.hypot(dx, dy) || 1;
      const target = 120 + 14 / Math.max(1, link.shared);
      const strength = Math.min(0.08, 0.012 + link.shared * 0.01);
      const force = (distance - target) * strength;
      const fx = (dx / distance) * force;
      const fy = (dy / distance) * force;
      left.vx += fx;
      left.vy += fy;
      right.vx -= fx;
      right.vy -= fy;
    }

    for (const node of nodes) {
      node.vx += (centerX - node.x) * CENTER_PULL;
      node.vy += (centerY - node.y) * CENTER_PULL;
      node.vx *= DAMPING;
      node.vy *= DAMPING;
      node.x += node.vx;
      node.y += node.vy;
      const padding = node.radius + 8;
      node.x = Math.max(padding, Math.min(this.width - padding, node.x));
      node.y = Math.max(padding, Math.min(this.height - padding, node.y));
    }

    // Enforce the 5px edge gap after the free step.
    for (let pass = 0; pass < 2; pass += 1) {
      for (let leftIndex = 0; leftIndex < nodes.length; leftIndex += 1) {
        const left = nodes[leftIndex]!;
        for (let rightIndex = leftIndex + 1; rightIndex < nodes.length; rightIndex += 1) {
          const right = nodes[rightIndex]!;
          const dx = right.x - left.x;
          const dy = right.y - left.y;
          const distance = Math.hypot(dx, dy) || 0.01;
          const minimum = left.radius + right.radius + MIN_GAP;
          if (distance >= minimum) continue;
          const overlap = (minimum - distance) / 2;
          const nx = dx / distance;
          const ny = dy / distance;
          left.x -= nx * overlap;
          left.y -= ny * overlap;
          right.x += nx * overlap;
          right.y += ny * overlap;
        }
      }
    }
  }

  private draw(): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.save();

    for (const link of this.links) {
      const left = this.nodes.get(link.a);
      const right = this.nodes.get(link.b);
      if (!left || !right) continue;
      const strength = Math.min(0.42, 0.1 + link.shared * 0.07);
      ctx.beginPath();
      ctx.moveTo(left.x, left.y);
      ctx.lineTo(right.x, right.y);
      ctx.strokeStyle = `rgba(21, 19, 16, ${strength})`;
      ctx.lineWidth = 1 + Math.min(3, link.shared * 0.5);
      ctx.stroke();
    }

    for (const node of this.nodes.values()) {
      const dead = node.state === 'dead';
      const active = node.state === 'active' || node.state === 'full';
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
      ctx.fillStyle = dead ? 'rgba(241, 236, 226, 0.55)' : 'rgba(248, 244, 236, 0.94)';
      ctx.fill();
      ctx.lineWidth = node.selected ? 2.4 : active ? 1.6 : 1.1;
      ctx.strokeStyle = dead
        ? 'rgba(108, 100, 89, 0.38)'
        : active
          ? 'rgba(21, 19, 16, 0.72)'
          : 'rgba(21, 19, 16, 0.34)';
      if (node.state === 'waiting' || dead) ctx.setLineDash([3, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      if (active) {
        ctx.beginPath();
        ctx.arc(node.x + node.radius * 0.62, node.y - node.radius * 0.62, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#e84822';
        ctx.fill();
      }

      const label = node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label;
      ctx.font = `${node.radius > 28 ? 13 : 11}px "DM Sans", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = dead ? 'rgba(108, 100, 89, 0.66)' : 'rgba(21, 19, 16, 0.78)';
      ctx.fillText(label, node.x, node.y, node.radius * 1.7);

      ctx.font = '10px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = 'rgba(108, 100, 89, 0.82)';
      const caption = dead ? 'dead' : `${node.players}/${node.capacity}`;
      ctx.fillText(caption, node.x, node.y + node.radius * 0.52, node.radius * 1.4);
    }

    ctx.restore();
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const hit = this.hitTest(event);
    this.hovered = hit;
    this.canvas.style.cursor = hit ? 'pointer' : 'default';
  };

  private readonly handlePointerLeave = (): void => {
    this.hovered = null;
    this.canvas.style.cursor = 'default';
  };

  private readonly handleClick = (event: PointerEvent): void => {
    const hit = this.hitTest(event);
    if (hit) this.onSelect(hit);
  };

  private hitTest(event: PointerEvent): string | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    for (const node of this.nodes.values()) {
      if (Math.hypot(node.x - x, node.y - y) <= node.radius + 6) return node.id;
    }
    return null;
  }
}

function radiusFor(room: ForceRoom): number {
  if (room.state === 'dead') return 18;
  return Math.min(42, 18 + room.players * 4);
}
