import fs from 'fs/promises';
import path from 'path';
import { ClientHistory, HistoryEntry } from './types';

export type { ClientHistory, HistoryEntry };

// Use process.cwd() for Docker compatibility (WORKDIR /app)
const HISTORY_FILE_PATH = path.resolve(process.cwd(), 'data', 'history.json');

async function ensureHistoryFileExists(): Promise<void> {
  try {
    await fs.access(HISTORY_FILE_PATH);
  } catch {
    await fs.mkdir(path.dirname(HISTORY_FILE_PATH), { recursive: true });
    await fs.writeFile(HISTORY_FILE_PATH, '{}', 'utf-8');
  }
}

export async function loadHistory(): Promise<ClientHistory> {
  await ensureHistoryFileExists();
  const data = await fs.readFile(HISTORY_FILE_PATH, 'utf-8');
  try {
    const parsed = JSON.parse(data) as ClientHistory;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch (e) {
    console.error(`[History] Failed to parse history JSON, resetting:`, e);
    return {};
  }
}

export async function getRecentHistoryEntries(
  clientId: string,
  count: number = 50
): Promise<HistoryEntry[]> {
  const history = await loadHistory();
  const clientHistory = history[clientId] || [];
  return clientHistory.slice(-count);
}

export async function getRecentTopics(clientId: string, count: number = 50): Promise<string[]> {
  const entries = await getRecentHistoryEntries(clientId, count);
  return entries.map(entry => entry.title);
}

export async function addHistoryEntry(
  clientId: string,
  entryOrTitle: string | HistoryEntry,
  date?: string
): Promise<void> {
  const history = await loadHistory();
  if (!history[clientId]) {
    history[clientId] = [];
  }

  const entry: HistoryEntry =
    typeof entryOrTitle === 'string'
      ? { title: entryOrTitle, date: date || new Date().toISOString().split('T')[0] }
      : entryOrTitle;

  history[clientId].push(entry);

  // Keep last 200 entries per client so file stays compact
  if (history[clientId].length > 200) {
    history[clientId] = history[clientId].slice(-200);
  }

  const json = JSON.stringify(history, null, 2);
  const tmpPath = `${HISTORY_FILE_PATH}.tmp`;
  await fs.mkdir(path.dirname(HISTORY_FILE_PATH), { recursive: true });
  await fs.writeFile(tmpPath, json, 'utf-8');
  await fs.rename(tmpPath, HISTORY_FILE_PATH);

  console.log(
    `[History] Saved entry for "${clientId}": "${entry.title}" (${entry.date}, cluster=${entry.clusterId || 'n/a'}). Total entries: ${history[clientId].length}`
  );
}
