import fs from 'fs/promises';
import path from 'path';
import { ClientConfig } from './types';

export type { ClientConfig };

const CONFIG_FILE_PATH = path.resolve(process.cwd(), 'config', 'clients.json');

export function isB2BClient(client: ClientConfig): boolean {
  return client.clientId === 'brosystems' || client.clientType.toLowerCase().includes('b2b');
}

export async function loadClients(): Promise<ClientConfig[]> {
  try {
    const data = await fs.readFile(CONFIG_FILE_PATH, 'utf-8');
    const parsed = JSON.parse(data) as ClientConfig[];
    if (!Array.isArray(parsed)) {
      throw new Error('clients.json must contain a JSON array');
    }
    return parsed;
  } catch (error) {
    console.error(`Failed to load clients config from ${CONFIG_FILE_PATH}:`, error);
    return [];
  }
}
