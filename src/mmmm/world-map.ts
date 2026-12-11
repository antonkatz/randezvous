export type WorldRoomState = 'waiting' | 'active' | 'full';

export interface WorldBeing {
  id: string;
  label: string;
  online: boolean;
  self: boolean;
}

export interface WorldRoom {
  id: string;
  label: string;
  detail: string;
  state: WorldRoomState;
  players: number;
  capacity: number;
  members: string[];
}

export interface WorldLink {
  a: string;
  b: string;
  /** Sum of both beings' recorded points from matching each other. */
  points: number;
}

export interface WorldData {
  beings: WorldBeing[];
  rooms: WorldRoom[];
  links: WorldLink[];
}

export interface WorldLinkSelection {
  a: string;
  b: string;
}

export interface WorldSelection {
  being: string | null;
  room: string | null;
  link: WorldLinkSelection | null;
}

export interface WorldMapOptions {
  onSelectBeing: (beingId: string) => void;
  onSelectRoom: (roomId: string) => void;
  onSelectLink: (a: string, b: string) => void;
}

interface BeingNode extends WorldBeing {
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
}

interface RoomNode extends WorldRoom {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  targetRadius: number;
  phase: number;
}

interface ScreenPoint {
  x: number;
  y: number;
}

type Hit =
  | { kind: 'being'; id: string }
  | { kind: 'room'; id: string }
  | { kind: 'link'; id: string; a: string; b: string };

interface PointerState extends ScreenPoint {
  pointerId: number;
}

const BEING_RADIUS = 8;
/** Minimum CSS-pixel gap between any two bodies at zoom 1. */
const MIN_GAP = 5;
const REPULSION_RANGE = 180;
const REPULSION = 900;
const BEING_DAMPING = 0.9;
const ROOM_DAMPING = 0.94;
const ROOM_PULL = 0.3;
const MAX_BEING_SPEED = 7;
const MAX_ROOM_SPEED = 2.4;
const ROOM_OUTER_BAND = 80;
const ZOOM_MIN = 0.35;
const ZOOM_MAX = 3;
const FRAME_MS = 1000 / 30;
const BEING_COLOR = '61, 220, 151';
const ACCENT = '#ff5a36';

/**
 * The endless MMMM world map. Rooms are containers, beings are bodies, and
 * record-backed match points both draw links and pull the layout together.
 */
export class WorldMap {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly beings = new Map<string, BeingNode>();
  private readonly rooms = new Map<string, RoomNode>();
  private links: WorldLink[] = [];
  private selected: WorldSelection = { being: null, room: null, link: null };
  private hoveredBeing: string | null = null;
  private hoveredRoom: string | null = null;
  private hoveredLink: string | null = null;
  private frame = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private cameraX = 0;
  private cameraY = 0;
  private zoom = 0.85;
  private cameraReady = false;
  private visible = true;
  private lastFrame = 0;
  private reducedMotion = false;
  private readonly motionQuery: MediaQueryList;
  private readonly mobileQuery: MediaQueryList;
  private readonly resizeObserver: ResizeObserver;
  private away = false;
  private disposed = false;
  private readonly pointers = new Map<number, PointerState>();
  private gesture: { startX: number; startY: number; moved: boolean } | null = null;
  private pinch: { distance: number; midX: number; midY: number } | null = null;
  private suppressSelect = false;
  private multiTouch = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: WorldMapOptions,
  ) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable.');
    this.ctx = context;
    this.motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.reducedMotion = this.motionQuery.matches;
    this.motionQuery.addEventListener('change', this.handleMotionChange);
    this.mobileQuery = window.matchMedia('(pointer: coarse)');
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement ?? canvas);
    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('focus', this.handleWindowFocus);
    document.addEventListener('visibilitychange', this.handleVisibility);
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerCancel);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.resize();
  }

  destroy(): void {
    this.disposed = true;
    this.stop();
    this.resizeObserver.disconnect();
    this.motionQuery.removeEventListener('change', this.handleMotionChange);
    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('focus', this.handleWindowFocus);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.pointers.clear();
  }

  setData(data: WorldData): void {
    const previousMembership = new Map<string, string>();
    for (const room of this.rooms.values()) {
      for (const member of room.members) previousMembership.set(member, room.id);
    }
    const previousBeingIds = new Set(this.beings.keys());
    const previousRoomIds = new Set(this.rooms.keys());

    const aliveBeings = new Set(data.beings.map((being) => being.id));
    for (const id of this.beings.keys()) {
      if (!aliveBeings.has(id)) this.beings.delete(id);
    }
    const newBeings = new Set<string>();
    for (const being of data.beings) {
      const existing = this.beings.get(being.id);
      if (existing) {
        Object.assign(existing, being);
        continue;
      }
      const spawn = this.spawnBeing(being);
      this.beings.set(being.id, {
        ...being,
        ...spawn,
        vx: 0,
        vy: 0,
        phase: hashedUnit(being.id, 9) * Math.PI * 2,
      });
      newBeings.add(being.id);
    }

    // New beings with an already placed partner start near that partner rather
    // than at an unrelated point in the endless world.
    for (const link of data.links) {
      const a = this.beings.get(link.a);
      const b = this.beings.get(link.b);
      if (!a || !b) continue;
      if (newBeings.has(a.id) && !newBeings.has(b.id)) {
        this.placeNear(a, b, link.a + link.b);
      } else if (newBeings.has(b.id) && !newBeings.has(a.id)) {
        this.placeNear(b, a, link.a + link.b);
      }
    }

    const aliveRooms = new Set(data.rooms.map((room) => room.id));
    for (const id of this.rooms.keys()) {
      if (!aliveRooms.has(id)) this.rooms.delete(id);
    }
    const newRooms = new Set<string>();
    for (const room of data.rooms) {
      const members = room.members.filter((member) => this.beings.has(member));
      const targetRadius = radiusFor(room.capacity, members.length);
      const existing = this.rooms.get(room.id);
      if (existing) {
        Object.assign(existing, room, {
          members,
          targetRadius,
        });
        continue;
      }
      const spawn = this.spawnRoom(room, members);
      this.rooms.set(room.id, {
        ...room,
        members,
        ...spawn,
        vx: 0,
        vy: 0,
        radius: targetRadius,
        targetRadius,
        phase: hashedUnit(room.id, 11) * Math.PI * 2,
      });
      newRooms.add(room.id);
    }

    const nextMembership = new Map<string, string>();
    for (const room of this.rooms.values()) {
      for (const member of room.members) {
        if (!nextMembership.has(member)) nextMembership.set(member, room.id);
      }
    }
    let membershipChanged = false;
    for (const [beingId, roomId] of nextMembership) {
      if (previousMembership.get(beingId) === roomId) continue;
      membershipChanged = true;
      const room = this.rooms.get(roomId);
      const being = this.beings.get(beingId);
      if (room && being) this.placeInside(room, being);
    }
    for (const beingId of previousMembership.keys()) {
      if (!nextMembership.has(beingId)) membershipChanged = true;
    }

    const previousLinks = new Set(this.links.map((link) => linkKey(link)));
    this.links = data.links.filter(
      (link) =>
        link.a !== link.b &&
        link.points > 0 &&
        this.beings.has(link.a) &&
        this.beings.has(link.b),
    );
    const linksChanged =
      previousLinks.size !== this.links.length ||
      this.links.some((link) => !previousLinks.has(linkKey(link)));
    if (
      this.hoveredLink !== null &&
      !this.links.some((link) => linkKey(link) === this.hoveredLink)
    ) {
      this.hoveredLink = null;
    }

    if (!this.cameraReady) {
      const self = this.selfNode();
      this.cameraX = self?.x ?? 0;
      this.cameraY = self?.y ?? 0;
      this.cameraReady = true;
    }

    let removed = false;
    for (const id of previousBeingIds) {
      if (!aliveBeings.has(id)) {
        removed = true;
        break;
      }
    }
    if (!removed) {
      for (const id of previousRoomIds) {
        if (!aliveRooms.has(id)) {
          removed = true;
          break;
        }
      }
    }
    if (this.reducedMotion) {
      if (newRooms.size > 0 || membershipChanged || linksChanged || removed) {
        this.settle(180);
      } else if (newBeings.size > 0) {
        this.settle(24);
      }
    } else if (this.visible) {
      this.draw();
    }
    this.start();
  }

  setSelected(selected: WorldSelection): void {
    if (
      selected.being === this.selected.being &&
      selected.room === this.selected.room &&
      sameLink(selected.link, this.selected.link)
    ) {
      return;
    }
    this.selected = {
      being: selected.being,
      room: selected.room,
      link: selected.link ? { ...selected.link } : null,
    };
    this.draw();
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (visible) {
      // The map regains the surface after a narrow-screen room closes, so
      // find the self again before the layout settles.
      this.centerCameraOnSelf();
      this.resize();
      this.draw();
      this.start();
    } else {
      this.stop();
    }
  }

  recenter(): void {
    this.centerCameraOnSelf();
    this.draw();
  }

  zoomBy(factor: number): void {
    this.zoomAt(this.width / 2, this.height / 2, factor);
  }

  private start(): void {
    if (
      this.frame ||
      this.disposed ||
      this.reducedMotion ||
      !this.visible ||
      document.hidden ||
      this.width <= 1 ||
      this.height <= 1
    ) {
      return;
    }
    this.lastFrame = 0;
    this.frame = requestAnimationFrame(this.animate);
  }

  private stop(): void {
    if (!this.frame) return;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private readonly animate = (now: number): void => {
    this.frame = 0;
    if (this.disposed || !this.visible || document.hidden) return;
    if (now - this.lastFrame < FRAME_MS) {
      this.frame = requestAnimationFrame(this.animate);
      return;
    }
    this.lastFrame = now;
    this.step(now, true);
    this.draw();
    this.frame = requestAnimationFrame(this.animate);
  };

  private readonly handleMotionChange = (event: MediaQueryListEvent): void => {
    this.reducedMotion = event.matches;
    if (this.reducedMotion) {
      this.stop();
      this.settle();
    } else {
      this.start();
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.away = true;
  };

  private readonly handleWindowFocus = (): void => {
    this.recenterAfterFocus();
  };

  private readonly handleVisibility = (): void => {
    if (document.hidden) {
      this.away = true;
      this.stop();
      return;
    }
    this.recenterAfterFocus();
    if (this.visible) {
      this.draw();
      this.start();
    }
  };

  /**
   * A phone that comes back from another app, a locked screen, or the tab
   * switcher should find its own being again. Focus and visibility share one
   * away flag so whichever event lands first recenters exactly once.
   */
  private recenterAfterFocus(): void {
    if (!this.away) return;
    this.away = false;
    if (!this.visible || !this.mobileQuery.matches) return;
    this.recenter();
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    if (width === this.width && height === this.height && this.dpr === this.pixelRatio()) {
      return;
    }
    this.width = width;
    this.height = height;
    this.dpr = this.pixelRatio();
    this.canvas.width = Math.floor(width * this.dpr);
    this.canvas.height = Math.floor(height * this.dpr);
    this.draw();
  }

  private pixelRatio(): number {
    return Math.min(2, window.devicePixelRatio || 1);
  }

  private settle(steps = 180): void {
    for (let index = 0; index < steps; index += 1) this.step(0, false);
    this.draw();
  }

  private spawnBeing(being: WorldBeing): { x: number; y: number } {
    if (being.self) return { x: 0, y: 0 };
    const angle = hashedUnit(being.id, 1) * Math.PI * 2;
    const distance = 80 + hashedUnit(being.id, 2) * 340;
    return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance };
  }

  private spawnRoom(
    room: WorldRoom,
    members: readonly string[],
  ): { x: number; y: number } {
    if (members.length > 0) {
      let x = 0;
      let y = 0;
      let count = 0;
      for (const member of members) {
        const node = this.beings.get(member);
        if (!node) continue;
        x += node.x;
        y += node.y;
        count += 1;
      }
      if (count > 0) return { x: x / count, y: y / count };
    }
    const angle = hashedUnit(room.id, 3) * Math.PI * 2;
    const distance = 100 + hashedUnit(room.id, 4) * 360;
    return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance };
  }

  private placeNear(target: BeingNode, anchor: BeingNode, salt: string): void {
    const angle = hashedUnit(salt, 5) * Math.PI * 2;
    const distance = 60 + hashedUnit(salt, 6) * 120;
    target.x = anchor.x + Math.cos(angle) * distance;
    target.y = anchor.y + Math.sin(angle) * distance;
    target.vx = 0;
    target.vy = 0;
  }

  private placeInside(room: RoomNode, being: BeingNode): void {
    const inner = Math.max(1, room.radius - BEING_RADIUS - MIN_GAP);
    const angle = hashedUnit(being.id + room.id, 7) * Math.PI * 2;
    const distance = inner * (0.15 + hashedUnit(being.id + room.id, 8) * 0.65);
    being.x = room.x + Math.cos(angle) * distance;
    being.y = room.y + Math.sin(angle) * distance;
    being.vx = 0;
    being.vy = 0;
  }

  private selfNode(): BeingNode | null {
    for (const being of this.beings.values()) {
      if (being.self) return being;
    }
    return null;
  }

  private centerCameraOnSelf(): void {
    const self = this.selfNode();
    if (self) {
      this.cameraX = self.x;
      this.cameraY = self.y;
    } else {
      this.cameraX = 0;
      this.cameraY = 0;
    }
  }

  private step(time: number, ambient: boolean): void {
    const beings = [...this.beings.values()];
    if (beings.length === 0) return;
    const rooms = [...this.rooms.values()];
    const memberRoom = new Map<string, RoomNode>();
    for (const room of rooms) {
      for (const member of room.members) {
        if (!memberRoom.has(member)) memberRoom.set(member, room);
      }
    }

    if (ambient && !this.reducedMotion) {
      for (const being of beings) {
        being.vx += Math.cos(time * 0.00013 + being.phase) * 0.0008;
        being.vy += Math.sin(time * 0.00011 + being.phase * 1.31) * 0.0008;
      }
      for (const room of rooms) {
        room.vx += Math.cos(time * 0.00007 + room.phase) * 0.0003;
        room.vy += Math.sin(time * 0.00006 + room.phase * 1.71) * 0.0003;
      }
    }

    for (const link of this.links) {
      const left = this.beings.get(link.a);
      const right = this.beings.get(link.b);
      if (!left || !right) continue;
      let dx = right.x - left.x;
      let dy = right.y - left.y;
      let distance = Math.hypot(dx, dy);
      if (distance < 0.01) {
        dx = 1;
        dy = 0;
        distance = 1;
      }
      const weight = Math.log1p(link.points);
      const target = Math.max(68, 210 - weight * 20);
      const strength = 0.0025 + Math.min(0.009, weight * 0.0014);
      const force = (distance - target) * strength;
      const fx = (dx / distance) * force;
      const fy = (dy / distance) * force;
      left.vx += fx;
      left.vy += fy;
      right.vx -= fx;
      right.vy -= fy;

      const leftRoom = memberRoom.get(left.id);
      const rightRoom = memberRoom.get(right.id);
      if (leftRoom && leftRoom !== rightRoom) {
        leftRoom.vx += fx * ROOM_PULL;
        leftRoom.vy += fy * ROOM_PULL;
      }
      if (rightRoom && rightRoom !== leftRoom) {
        rightRoom.vx -= fx * ROOM_PULL;
        rightRoom.vy -= fy * ROOM_PULL;
      }
    }

    const buckets = this.buckets(beings);
    for (const being of beings) {
      const bucketX = Math.floor(being.x / REPULSION_RANGE);
      const bucketY = Math.floor(being.y / REPULSION_RANGE);
      for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
        for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
          const bucket = buckets.get(`${bucketX + offsetX}:${bucketY + offsetY}`);
          if (!bucket) continue;
          for (const other of bucket) {
            if (other.id <= being.id) continue;
            const dx = other.x - being.x;
            const dy = other.y - being.y;
            const distanceSquared = dx * dx + dy * dy;
            if (distanceSquared > REPULSION_RANGE * REPULSION_RANGE) continue;
            const distance = Math.max(1, Math.sqrt(distanceSquared));
            const force = REPULSION / (distance * distance);
            const fx = (dx / distance) * force;
            const fy = (dy / distance) * force;
            being.vx -= fx;
            being.vy -= fy;
            other.vx += fx;
            other.vy += fy;
          }
        }
      }
    }

    for (const room of rooms) {
      for (const being of beings) {
        if (memberRoom.get(being.id) === room) continue;
        const dx = being.x - room.x;
        const dy = being.y - room.y;
        const distance = Math.hypot(dx, dy) || 0.01;
        const surface = room.radius + BEING_RADIUS + MIN_GAP;
        if (distance >= surface + ROOM_OUTER_BAND) continue;
        const fade = 1 - clamp((distance - surface) / ROOM_OUTER_BAND, 0, 1);
        const push = 0.09 * fade;
        being.vx += (dx / distance) * push;
        being.vy += (dy / distance) * push;
      }
    }

    for (let leftIndex = 0; leftIndex < rooms.length; leftIndex += 1) {
      const left = rooms[leftIndex]!;
      for (let rightIndex = leftIndex + 1; rightIndex < rooms.length; rightIndex += 1) {
        const right = rooms[rightIndex]!;
        const dx = right.x - left.x;
        const dy = right.y - left.y;
        const distance = Math.hypot(dx, dy) || 0.01;
        const surface = left.radius + right.radius + MIN_GAP;
        if (distance >= surface + ROOM_OUTER_BAND) continue;
        const fade = 1 - clamp((distance - surface) / ROOM_OUTER_BAND, 0, 1);
        const push = 0.05 * fade;
        left.vx -= (dx / distance) * push;
        left.vy -= (dy / distance) * push;
        right.vx += (dx / distance) * push;
        right.vy += (dy / distance) * push;
      }
    }

    for (const being of beings) {
      being.vx *= BEING_DAMPING;
      being.vy *= BEING_DAMPING;
      clampSpeed(being, MAX_BEING_SPEED);
      being.x += being.vx;
      being.y += being.vy;
    }

    for (const room of rooms) {
      room.vx *= ROOM_DAMPING;
      room.vy *= ROOM_DAMPING;
      clampSpeed(room, MAX_ROOM_SPEED);
      const dx = room.vx;
      const dy = room.vy;
      room.x += dx;
      room.y += dy;
      room.radius += (room.targetRadius - room.radius) * 0.12;
      if (dx !== 0 || dy !== 0) this.translateMembers(room, dx, dy);
      this.constrainMembers(room);
    }

    for (let pass = 0; pass < 2; pass += 1) {
      this.resolveRoomCollisions(rooms);
      for (const room of rooms) this.constrainMembers(room);
      for (const room of rooms) this.pushOutsiders(room, beings, memberRoom);
      this.resolveBeingCollisions(beings);
    }
    for (const room of rooms) this.constrainMembers(room);
  }

  private buckets(beings: readonly BeingNode[]): Map<string, BeingNode[]> {
    const buckets = new Map<string, BeingNode[]>();
    for (const being of beings) {
      const key = `${Math.floor(being.x / REPULSION_RANGE)}:${Math.floor(
        being.y / REPULSION_RANGE,
      )}`;
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, (bucket = []));
      bucket.push(being);
    }
    return buckets;
  }

  private translateMembers(room: RoomNode, dx: number, dy: number): void {
    for (const member of room.members) {
      const being = this.beings.get(member);
      if (!being) continue;
      being.x += dx;
      being.y += dy;
    }
  }

  private constrainMembers(room: RoomNode): void {
    const inner = Math.max(1, room.radius - BEING_RADIUS - MIN_GAP);
    for (const member of room.members) {
      const being = this.beings.get(member);
      if (!being) continue;
      const dx = being.x - room.x;
      const dy = being.y - room.y;
      const distance = Math.hypot(dx, dy);
      if (distance <= inner) continue;
      const nx = distance > 0.01 ? dx / distance : 1;
      const ny = distance > 0.01 ? dy / distance : 0;
      being.x = room.x + nx * inner;
      being.y = room.y + ny * inner;
      const outward = being.vx * nx + being.vy * ny;
      if (outward > 0) {
        being.vx -= nx * outward;
        being.vy -= ny * outward;
      }
    }
  }

  private pushOutsiders(
    room: RoomNode,
    beings: readonly BeingNode[],
    memberRoom: ReadonlyMap<string, RoomNode>,
  ): void {
    const surface = room.radius + BEING_RADIUS + MIN_GAP;
    for (const being of beings) {
      if (memberRoom.get(being.id) === room) continue;
      const dx = being.x - room.x;
      const dy = being.y - room.y;
      const distance = Math.hypot(dx, dy);
      if (distance >= surface) continue;
      const nx = distance > 0.01 ? dx / distance : 1;
      const ny = distance > 0.01 ? dy / distance : 0;
      being.x = room.x + nx * surface;
      being.y = room.y + ny * surface;
      const inward = being.vx * nx + being.vy * ny;
      if (inward < 0) {
        being.vx -= nx * inward;
        being.vy -= ny * inward;
      }
    }
  }

  private resolveRoomCollisions(rooms: readonly RoomNode[]): void {
    for (let leftIndex = 0; leftIndex < rooms.length; leftIndex += 1) {
      const left = rooms[leftIndex]!;
      for (let rightIndex = leftIndex + 1; rightIndex < rooms.length; rightIndex += 1) {
        const right = rooms[rightIndex]!;
        const dx = right.x - left.x;
        const dy = right.y - left.y;
        const distance = Math.hypot(dx, dy) || 0.01;
        const minimum = left.radius + right.radius + MIN_GAP;
        if (distance >= minimum) continue;
        const nx = dx / distance;
        const ny = dy / distance;
        const overlap = (minimum - distance) / 2;
        this.translateRoom(left, -nx * overlap, -ny * overlap);
        this.translateRoom(right, nx * overlap, ny * overlap);
      }
    }
  }

  private translateRoom(room: RoomNode, dx: number, dy: number): void {
    room.x += dx;
    room.y += dy;
    this.translateMembers(room, dx, dy);
  }

  private resolveBeingCollisions(beings: readonly BeingNode[]): void {
    const buckets = this.buckets(beings);
    const minimum = BEING_RADIUS * 2 + MIN_GAP;
    for (const being of beings) {
      const bucketX = Math.floor(being.x / REPULSION_RANGE);
      const bucketY = Math.floor(being.y / REPULSION_RANGE);
      for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
        for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
          const bucket = buckets.get(`${bucketX + offsetX}:${bucketY + offsetY}`);
          if (!bucket) continue;
          for (const other of bucket) {
            if (other.id <= being.id) continue;
            const dx = other.x - being.x;
            const dy = other.y - being.y;
            const distance = Math.hypot(dx, dy) || 0.01;
            if (distance >= minimum) continue;
            const nx = dx / distance;
            const ny = dy / distance;
            const overlap = (minimum - distance) / 2;
            being.x -= nx * overlap;
            being.y -= ny * overlap;
            other.x += nx * overlap;
            other.y += ny * overlap;
          }
        }
      }
    }
  }

  private draw(): void {
    if (this.width <= 1 || this.height <= 1 || this.disposed) return;
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    const compact = this.width < 460 || this.height < 240;
    const zoom = this.zoom;
    ctx.setTransform(
      this.dpr * zoom,
      0,
      0,
      this.dpr * zoom,
      this.dpr * (this.width / 2 - this.cameraX * zoom),
      this.dpr * (this.height / 2 - this.cameraY * zoom),
    );

    const halfWidth = this.width / (2 * zoom);
    const halfHeight = this.height / (2 * zoom);
    const left = this.cameraX - halfWidth;
    const right = this.cameraX + halfWidth;
    const top = this.cameraY - halfHeight;
    const bottom = this.cameraY + halfHeight;

    for (const room of this.rooms.values()) {
      if (outside(room.x, room.y, room.radius, left, right, top, bottom)) continue;
      ctx.beginPath();
      ctx.arc(room.x, room.y, room.radius, 0, Math.PI * 2);
      ctx.fillStyle =
        room.state === 'full'
          ? 'rgba(233, 226, 214, 0.3)'
          : 'rgba(255, 255, 255, 0.16)';
      ctx.fill();
    }

    const focusBeing = this.hoveredBeing ?? this.selected.being;
    const focusRoom = this.selected.room ? this.rooms.get(this.selected.room) : null;
    const focusLink =
      this.hoveredLink ?? (this.selected.link ? linkKey(this.selected.link) : null);
    const now = this.reducedMotion ? 0 : performance.now();
    for (const link of this.links) {
      const leftNode = this.beings.get(link.a);
      const rightNode = this.beings.get(link.b);
      if (!leftNode || !rightNode) continue;
      if (
        Math.max(leftNode.x, rightNode.x) < left ||
        Math.min(leftNode.x, rightNode.x) > right ||
        Math.max(leftNode.y, rightNode.y) < top ||
        Math.min(leftNode.y, rightNode.y) > bottom
      ) {
        continue;
      }
      const active = focusLink !== null && linkKey(link) === focusLink;
      let focused = true;
      if (focusLink) {
        focused = active;
      } else if (focusBeing) {
        focused = link.a === focusBeing || link.b === focusBeing;
      } else if (focusRoom) {
        focused = focusRoom.members.includes(link.a) && focusRoom.members.includes(link.b);
      }
      const weight = Math.log1p(link.points);
      const alpha = clamp(0.07 + weight * 0.045, 0.07, 0.38) * (focused ? 1 : 0.2);
      ctx.beginPath();
      ctx.moveTo(leftNode.x, leftNode.y);
      ctx.lineTo(rightNode.x, rightNode.y);
      if (active) {
        ctx.strokeStyle = 'rgba(255, 90, 54, 0.72)';
        ctx.lineWidth = (1.3 + Math.min(2.3, weight * 0.34)) / zoom;
      } else {
        ctx.strokeStyle = `rgba(112, 112, 108, ${alpha})`;
        ctx.lineWidth = (0.7 + Math.min(2.3, weight * 0.34)) / zoom;
      }
      ctx.stroke();
    }

    for (const room of this.rooms.values()) {
      if (outside(room.x, room.y, room.radius, left, right, top, bottom)) continue;
      const full = room.state === 'full';
      const active = room.state === 'active';
      const selected = this.selected.room === room.id;
      ctx.beginPath();
      ctx.arc(room.x, room.y, room.radius, 0, Math.PI * 2);
      ctx.lineWidth = (full ? 2.4 : active ? 1.8 : 1.3) / zoom;
      ctx.strokeStyle = full
        ? 'rgba(246, 242, 234, 0.82)'
        : active
          ? 'rgba(246, 242, 234, 0.64)'
          : 'rgba(246, 242, 234, 0.32)';
      ctx.stroke();
      ctx.setLineDash([]);

      if (active) {
        const dotX = room.x + room.radius * 0.72;
        const dotY = room.y - room.radius * 0.72;
        ctx.beginPath();
        ctx.arc(dotX, dotY, 3.4 / zoom, 0, Math.PI * 2);
        ctx.fillStyle = ACCENT;
        ctx.fill();
      }

      if (selected) {
        ctx.beginPath();
        ctx.arc(room.x, room.y, room.radius + 4 / zoom, 0, Math.PI * 2);
        ctx.lineWidth = 1.6 / zoom;
        ctx.strokeStyle = 'rgba(255, 90, 54, 0.58)';
        ctx.stroke();
      }

      const label = truncate(room.label, 26);
      ctx.font = `${13 / zoom}px "Manrope", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(246, 242, 234, 0.72)';
      ctx.fillText(label, room.x, room.y - room.radius - 14 / zoom);
      if (!compact) {
        ctx.font = `${11 / zoom}px "Manrope", system-ui, sans-serif`;
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(185, 179, 169, 0.72)';
        ctx.fillText(room.detail, room.x, room.y - room.radius - 12 / zoom);
      }
    }

    for (const being of this.beings.values()) {
      if (
        outside(
          being.x,
          being.y,
          BEING_RADIUS + 4,
          left,
          right,
          top,
          bottom,
        )
      ) {
        continue;
      }
      const selected = this.selected.being === being.id;
      const hovered = this.hoveredBeing === being.id;
      const linkEndpoint = Boolean(
        this.selected.link &&
          (being.id === this.selected.link.a || being.id === this.selected.link.b),
      );
      const pulse = this.reducedMotion
        ? 0.84
        : 0.76 + 0.1 * (0.5 + 0.5 * Math.sin(now / 900 + being.phase));
      if (being.online) {
        ctx.beginPath();
        ctx.arc(being.x, being.y, BEING_RADIUS + 3.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${BEING_COLOR}, 0.075)`;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(being.x, being.y, BEING_RADIUS, 0, Math.PI * 2);
      if (being.online) {
        ctx.fillStyle = `rgba(${BEING_COLOR}, ${pulse.toFixed(3)})`;
        ctx.fill();
      }
      ctx.lineWidth = 1.4 / Math.min(1.4, zoom);
      ctx.strokeStyle = being.online
        ? 'rgba(33, 104, 96, 0.92)'
        : 'rgba(47, 143, 131, 0.58)';
      ctx.stroke();

      if (being.self) {
        ctx.beginPath();
        ctx.arc(being.x, being.y, BEING_RADIUS + 3 / zoom, 0, Math.PI * 2);
        ctx.lineWidth = 1.4 / zoom;
        ctx.strokeStyle = 'rgba(255, 90, 54, 0.72)';
        ctx.stroke();
      }
      if (selected || hovered || linkEndpoint) {
        ctx.beginPath();
        ctx.arc(being.x, being.y, BEING_RADIUS + 4.5 / zoom, 0, Math.PI * 2);
        ctx.lineWidth = 1.3 / zoom;
        ctx.strokeStyle = selected
          ? 'rgba(255, 90, 54, 0.7)'
          : linkEndpoint
            ? 'rgba(255, 90, 54, 0.5)'
            : 'rgba(246, 242, 234, 0.28)';
        ctx.stroke();
      }
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const labelBeingId = this.hoveredBeing ?? this.selected.being;
    if (labelBeingId) {
      const being = this.beings.get(labelBeingId);
      if (being) this.drawTooltip(being);
    }
    if (!this.hoveredBeing && this.hoveredLink) {
      const link = this.links.find((entry) => linkKey(entry) === this.hoveredLink);
      if (link) this.drawLinkTooltip(link);
    }
  }

  private drawLinkTooltip(link: WorldLink): void {
    const left = this.beings.get(link.a);
    const right = this.beings.get(link.b);
    if (!left || !right) return;
    const ctx = this.ctx;
    const screenX =
      (((left.x + right.x) / 2 - this.cameraX) * this.zoom + this.width / 2);
    const screenY =
      (((left.y + right.y) / 2 - this.cameraY) * this.zoom + this.height / 2 - 12);
    const points = `${link.points} ${link.points === 1 ? 'shared point' : 'shared points'}`;
    const label = truncate(`${left.label} ↔ ${right.label} · ${points}`, 64);
    ctx.font = '14px "Manrope", system-ui, sans-serif';
    const width = Math.ceil(ctx.measureText(label).width) + 16;
    const height = 24;
    const x = clamp(screenX - width / 2, 4, this.width - width - 4);
    const y = clamp(screenY - height, 4, this.height - height - 4);
    roundedRect(ctx, x, y, width, height, 6);
    ctx.fillStyle = 'rgba(26, 26, 35, 0.96)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(246, 242, 234, 0.16)';
    ctx.stroke();
    ctx.fillStyle = 'rgba(246, 242, 234, 0.82)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + width / 2, y + height / 2 + 0.5);
  }

  private drawTooltip(being: BeingNode): void {
    const ctx = this.ctx;
    const screenX = (being.x - this.cameraX) * this.zoom + this.width / 2;
    const screenY =
      (being.y - this.cameraY) * this.zoom + this.height / 2 - BEING_RADIUS * this.zoom - 10;
    const label = truncate(being.label, 44);
    ctx.font = '14px "Manrope", system-ui, sans-serif';
    const width = Math.ceil(ctx.measureText(label).width) + 16;
    const height = 24;
    const x = clamp(screenX - width / 2, 4, this.width - width - 4);
    const y = clamp(screenY - height, 4, this.height - height - 4);
    roundedRect(ctx, x, y, width, height, 6);
    ctx.fillStyle = 'rgba(26, 26, 35, 0.96)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(246, 242, 234, 0.16)';
    ctx.stroke();
    ctx.fillStyle = 'rgba(246, 242, 234, 0.82)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + width / 2, y + height / 2 + 0.5);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = this.localPoint(event);
    this.canvas.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, { ...point, pointerId: event.pointerId });
    this.hoveredBeing = null;
    this.hoveredRoom = null;
    this.hoveredLink = null;
    this.suppressSelect = false;
    this.gesture = null;
    this.pinch = null;
    if (this.pointers.size === 1) {
      this.multiTouch = false;
      this.gesture = {
        startX: point.x,
        startY: point.y,
        moved: false,
      };
    } else if (this.pointers.size === 2) {
      this.multiTouch = true;
      this.pinch = this.pinchState();
      this.suppressSelect = true;
    }
    this.canvas.style.cursor = 'grabbing';
    this.draw();
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const point = this.localPoint(event);
    const tracked = this.pointers.get(event.pointerId);
    if (!tracked) {
      this.updateHover(point);
      return;
    }
    const previous = { x: tracked.x, y: tracked.y };
    tracked.x = point.x;
    tracked.y = point.y;
    if (this.pointers.size >= 2) {
      const next = this.pinchState();
      if (this.pinch && next) {
        const factor = next.distance / Math.max(1, this.pinch.distance);
        this.zoomAt(next.midX, next.midY, factor);
        this.cameraX -= (next.midX - this.pinch.midX) / this.zoom;
        this.cameraY -= (next.midY - this.pinch.midY) / this.zoom;
      }
      this.pinch = next;
      this.draw();
      return;
    }
    if (!this.gesture) return;
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    if (
      Math.abs(point.x - this.gesture.startX) +
        Math.abs(point.y - this.gesture.startY) >
      4
    ) {
      this.gesture.moved = true;
    }
    if (!this.gesture.moved) return;
    this.cameraX -= dx / this.zoom;
    this.cameraY -= dy / this.zoom;
    this.draw();
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    const point = this.localPoint(event);
    const wasTracked = this.pointers.delete(event.pointerId);
    if (!wasTracked) return;
    if (this.pointers.size === 0) {
      const dragged = this.gesture?.moved === true || this.suppressSelect || this.multiTouch;
      this.gesture = null;
      this.pinch = null;
      this.suppressSelect = false;
      this.multiTouch = false;
      this.canvas.style.cursor = 'grab';
      if (!dragged) {
        const hit = this.hitTest(point);
        if (hit?.kind === 'being') this.options.onSelectBeing(hit.id);
        else if (hit?.kind === 'link') this.options.onSelectLink(hit.a, hit.b);
        else if (hit?.kind === 'room') this.options.onSelectRoom(hit.id);
      }
      this.updateHover(point);
      this.draw();
    } else if (this.pointers.size === 1) {
      const remaining = [...this.pointers.values()][0];
      if (remaining) {
        this.gesture = {
          startX: remaining.x,
          startY: remaining.y,
          moved: false,
        };
      }
      this.pinch = null;
      this.suppressSelect = false;
    }
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size === 0) {
      this.gesture = null;
      this.pinch = null;
      this.suppressSelect = false;
      this.multiTouch = false;
      this.canvas.style.cursor = 'grab';
      this.draw();
    }
  };

  private readonly handlePointerLeave = (): void => {
    if (this.pointers.size > 0) return;
    if (
      this.hoveredBeing === null &&
      this.hoveredRoom === null &&
      this.hoveredLink === null
    ) {
      return;
    }
    this.hoveredBeing = null;
    this.hoveredRoom = null;
    this.hoveredLink = null;
    this.canvas.style.cursor = 'grab';
    this.draw();
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const point = this.localPoint(event);
    this.zoomAt(point.x, point.y, Math.exp(-event.deltaY * 0.0015));
  };

  private zoomAt(screenX: number, screenY: number, factor: number): void {
    const before = this.screenToWorld(screenX, screenY);
    this.zoom = clamp(this.zoom * factor, ZOOM_MIN, ZOOM_MAX);
    const after = this.screenToWorld(screenX, screenY);
    this.cameraX += before.x - after.x;
    this.cameraY += before.y - after.y;
    this.draw();
  }

  private updateHover(point: ScreenPoint): void {
    const hit = this.hitTest(point);
    const being = hit?.kind === 'being' ? hit.id : null;
    const room = hit?.kind === 'room' ? hit.id : null;
    const link = hit?.kind === 'link' ? hit.id : null;
    if (
      being === this.hoveredBeing &&
      room === this.hoveredRoom &&
      link === this.hoveredLink
    ) {
      return;
    }
    this.hoveredBeing = being;
    this.hoveredRoom = room;
    this.hoveredLink = link;
    this.canvas.style.cursor = hit ? 'pointer' : 'grab';
    this.draw();
  }

  private hitTest(point: ScreenPoint): Hit | null {
    const world = this.screenToWorld(point.x, point.y);
    let nearestBeing: { id: string; distance: number } | null = null;
    for (const being of this.beings.values()) {
      const distance = Math.hypot(being.x - world.x, being.y - world.y);
      if (distance > BEING_RADIUS + 5 / this.zoom) continue;
      if (!nearestBeing || distance < nearestBeing.distance) {
        nearestBeing = { id: being.id, distance };
      }
    }
    if (nearestBeing) return { kind: 'being', id: nearestBeing.id };

    // A link is a thin target, so give it a small screen-space halo. Beings
    // still win near an endpoint, and a room only wins away from a link.
    const link = linkAtPoint(this.links, this.beings, world.x, world.y, this.zoom);
    if (link) {
      return { kind: 'link', id: linkKey(link), a: link.a, b: link.b };
    }

    for (const room of this.rooms.values()) {
      const distance = Math.hypot(room.x - world.x, room.y - world.y);
      if (distance <= room.radius + 4 / this.zoom) {
        return { kind: 'room', id: room.id };
      }
    }
    return null;
  }

  private pinchState(): { distance: number; midX: number; midY: number } | null {
    if (this.pointers.size < 2) return null;
    const [first, second] = [...this.pointers.values()];
    if (!first || !second) return null;
    return {
      distance: Math.hypot(second.x - first.x, second.y - first.y),
      midX: (first.x + second.x) / 2,
      midY: (first.y + second.y) / 2,
    };
  }

  private localPoint(event: MouseEvent | PointerEvent | WheelEvent): ScreenPoint {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private screenToWorld(x: number, y: number): ScreenPoint {
    return {
      x: (x - this.width / 2) / this.zoom + this.cameraX,
      y: (y - this.height / 2) / this.zoom + this.cameraY,
    };
  }
}

function radiusFor(capacity: number, members: number): number {
  const capacityRadius = 46 + Math.max(0, capacity - 2) * 3;
  const fitRadius =
    Math.sqrt(Math.max(1, members)) * (BEING_RADIUS * 2 + MIN_GAP) * 0.9 + 20;
  return Math.max(46, capacityRadius, fitRadius);
}

/**
 * The nearest link under a world-space point, or null. Links get a
 * screen-space halo so a thin line stays clickable at every zoom.
 */
export function linkAtPoint<T extends { x: number; y: number }>(
  links: readonly WorldLink[],
  positions: ReadonlyMap<string, T>,
  x: number,
  y: number,
  zoom: number,
): WorldLink | null {
  const tolerance = 6 / zoom;
  let nearest: { link: WorldLink; distance: number } | null = null;
  for (const link of links) {
    const left = positions.get(link.a);
    const right = positions.get(link.b);
    if (!left || !right) continue;
    const halfWidth =
      (0.7 + Math.min(2.3, Math.log1p(link.points) * 0.34)) / zoom / 2;
    const reach = tolerance + halfWidth;
    if (
      x < Math.min(left.x, right.x) - reach ||
      x > Math.max(left.x, right.x) + reach ||
      y < Math.min(left.y, right.y) - reach ||
      y > Math.max(left.y, right.y) + reach
    ) {
      continue;
    }
    const distance = segmentDistance(x, y, left.x, left.y, right.x, right.y);
    if (distance > reach) continue;
    if (!nearest || distance < nearest.distance) nearest = { link, distance };
  }
  return nearest?.link ?? null;
}

function linkKey(link: { a: string; b: string }): string {
  return link.a < link.b ? `${link.a}:${link.b}` : `${link.b}:${link.a}`;
}

function sameLink(
  left: { a: string; b: string } | null,
  right: { a: string; b: string } | null,
): boolean {
  if (!left || !right) return left === right;
  return left.a === right.a && left.b === right.b;
}

function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lengthSquared, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function hashedUnit(value: string, salt: number): number {
  let hash = 2166136261 ^ salt;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function clampSpeed(body: { vx: number; vy: number }, maximum: number): void {
  const speed = Math.hypot(body.vx, body.vy);
  if (speed <= maximum) return;
  body.vx = (body.vx / speed) * maximum;
  body.vy = (body.vy / speed) * maximum;
}

function outside(
  x: number,
  y: number,
  radius: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
): boolean {
  return x + radius < left || x - radius > right || y + radius < top || y - radius > bottom;
}

function truncate(value: string, maximum: number): string {
  return value.length > maximum ? `${value.slice(0, maximum - 1)}…` : value;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
