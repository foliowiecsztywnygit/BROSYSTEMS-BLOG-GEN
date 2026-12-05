import fs from 'fs/promises';
import path from 'path';

export type PublishMode = 'pr' | 'direct';

export interface SitePageLink {
  path: string;
  label: string;
}

export interface ClientConfig {
  clientId: string;
  clientName: string;
  clientType: string;
  location: string;
  attractionsList: string[];
  keywords: string[];
  githubRepo: string;
  destinationFolder: string;
  cronSchedule: string;
  deployWebhookUrl?: string;
  publishMode?: PublishMode;
  enableWebSearch?: boolean;
  blogBasePath?: string;
  sitePages?: SitePageLink[];
  verifiedFacts?: string[];
  topicsFile?: string;
}

const CONFIG_FILE_PATH = path.resolve(process.cwd(), 'config', 'clients.json');

export function isB2BClient(client: ClientConfig): boolean {
  return client.clientId === 'brosystems' || client.clientType.toLowerCase().includes('b2b');
}

export function getPublishMode(client: ClientConfig): PublishMode {
  if (client.publishMode === 'pr' || client.publishMode === 'direct') {
    return client.publishMode;
  }
  return isB2BClient(client) ? 'pr' : 'direct';
}

export async function loadClients(): Promise<ClientConfig[]> {
  try {
    const data = await fs.readFile(CONFIG_FILE_PATH, 'utf-8');
    return JSON.parse(data) as ClientConfig[];
  } catch (error) {
    console.error(`Failed to load clients config from ${CONFIG_FILE_PATH}:`, error);
    return [];
  }
}
