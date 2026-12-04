import { isRecord } from '../internet/validation';

export interface GameEvent {
  id: string;
  title: string;
  description: string;
  startsAt: number;
  endsAt: number;
}

export interface EventSnapshot {
  generatedAt: number;
  events: GameEvent[];
}

const MAX_EVENTS = 64;
const MAX_TITLE = 80;
const MAX_DESCRIPTION = 500;
const MAX_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/u;

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parseEvent(value: unknown): GameEvent | null {
  if (!isRecord(value)) return null;
  if (
    Object.keys(value).some(
      (key) => !['id', 'title', 'description', 'startsAt', 'endsAt'].includes(key),
    )
  ) {
    return null;
  }
  if (typeof value.id !== 'string' || !EVENT_ID.test(value.id)) return null;
  if (typeof value.title !== 'string') return null;
  const title = value.title.trim();
  if (title.length === 0 || title.length > MAX_TITLE) return null;
  if (typeof value.description !== 'string') return null;
  const description = value.description.trim();
  if (description.length > MAX_DESCRIPTION) return null;
  if (!isTimestamp(value.startsAt) || !isTimestamp(value.endsAt)) return null;
  if (value.endsAt <= value.startsAt) return null;
  if (value.endsAt - value.startsAt > MAX_WINDOW_MS) return null;
  return { id: value.id, title, description, startsAt: value.startsAt, endsAt: value.endsAt };
}

export function parseEventSnapshot(value: unknown): EventSnapshot | null {
  if (!isRecord(value)) return null;
  if (!isTimestamp(value.generatedAt)) return null;
  if (!Array.isArray(value.events) || value.events.length > MAX_EVENTS) return null;
  const events: GameEvent[] = [];
  const ids = new Set<string>();
  for (const entry of value.events) {
    const event = parseEvent(entry);
    if (!event || ids.has(event.id)) return null;
    ids.add(event.id);
    events.push(event);
  }
  events.sort((left, right) => left.startsAt - right.startsAt || left.id.localeCompare(right.id));
  return { generatedAt: value.generatedAt, events };
}

export function isEventLive(event: GameEvent, now = Date.now()): boolean {
  return event.startsAt <= now && now < event.endsAt;
}

export function isEventUpcoming(event: GameEvent, now = Date.now()): boolean {
  return event.startsAt > now;
}

export function formatEventCountdown(target: number, now = Date.now()): string {
  const remaining = Math.max(0, target - now);
  const totalSeconds = Math.ceil(remaining / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}
