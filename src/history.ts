import fs from 'fs/promises';
import path from 'path';
import { PublishMode } from './config';

export interface HistoryEntry {
  title: string;
  date: string;
  slug?: string;
  topicId?: string;
  pillar?: string;
  primaryKeyword?: string;
  publishMode?: PublishMode;
  url?: string;
}

export interface ClientHistory {
  [clientId: string]: HistoryEntry[];
}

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
    return JSON.parse(data) as ClientHistory;
  } catch (e) {
    console.error(`[History] Failed to parse history JSON, returning empty object:`, e);
    return {};
  }
}

export async function getClientHistory(clientId: string, count: number = 100): Promise<HistoryEntry[]> {
  const history = await loadHistory();
  const entries = history[clientId] || [];
  return entries.slice(-count);
}

export async function getRecentTopics(clientId: string, count: number = 50): Promise<string[]> {
  const entries = await getClientHistory(clientId, count);
  return entries.map((entry) => entry.title);
}

export async function addHistoryEntry(clientId: string, entry: HistoryEntry): Promise<void> {
  const history = await loadHistory();
  if (!history[clientId]) {
    history[clientId] = [];
  }

  history[clientId].push(entry);

  const tmpPath = `${HISTORY_FILE_PATH}.tmp`;
  const json = JSON.stringify(history, null, 2);
  await fs.writeFile(tmpPath, json, 'utf-8');
  await fs.rename(tmpPath, HISTORY_FILE_PATH);

  console.log(
    `[History] Saved entry for "${clientId}": "${entry.title}" (${entry.date}, topicId=${entry.topicId || 'n/a'}). Total: ${history[clientId].length}`
  );
}
