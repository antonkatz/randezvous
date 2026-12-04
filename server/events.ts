import { readFile } from 'node:fs/promises';
import { isRecord } from '../src/internet/validation';

export interface SeedEvent {
  id: string;
  title: string;
  description: string;
  startsAt: number;
  endsAt: number;
}

export interface SeedEventSnapshot {
  generatedAt: number;
  events: SeedEvent[];
}

export const MAX_EVENTS = 64;
export const MAX_EVENT_TITLE = 80;
export const MAX_EVENT_DESCRIPTION = 500;
export const MAX_EVENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/u;

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parseEvent(value: unknown): SeedEvent | null {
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
  if (title.length === 0 || title.length > MAX_EVENT_TITLE) return null;
  if (typeof value.description !== 'string') return null;
  const description = value.description.trim();
  if (description.length > MAX_EVENT_DESCRIPTION) return null;
  if (!isTimestamp(value.startsAt) || !isTimestamp(value.endsAt)) return null;
  if (value.endsAt <= value.startsAt) return null;
  if (value.endsAt - value.startsAt > MAX_EVENT_WINDOW_MS) return null;
  return {
    id: value.id,
    title,
    description,
    startsAt: value.startsAt,
    endsAt: value.endsAt,
  };
}

/** Strictly parse the seed's event configuration file. */
export function parseSeedEventConfig(value: unknown): SeedEvent[] | null {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'events')) return null;
  if (!Array.isArray(value.events) || value.events.length > MAX_EVENTS) return null;
  const events: SeedEvent[] = [];
  const ids = new Set<string>();
  for (const entry of value.events) {
    const event = parseEvent(entry);
    if (!event || ids.has(event.id)) return null;
    ids.add(event.id);
    events.push(event);
  }
  events.sort((left, right) => left.startsAt - right.startsAt || left.id.localeCompare(right.id));
  return events;
}

/** Load the event list. A missing or invalid file produces no events. */
export async function loadSeedEvents(path: string): Promise<SeedEvent[]> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return parseSeedEventConfig(parsed) ?? [];
  } catch {
    console.warn(`[rdz] no readable MMMM event list at ${path}`);
    return [];
  }
}
