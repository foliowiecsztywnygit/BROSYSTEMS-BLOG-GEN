import 'dotenv/config';
import { loadClients } from './config';
import { runClientJob } from './engine';

async function main() {
  const targetClientId = process.argv[2] || 'brosystems';
  const clients = await loadClients();
  const client = clients.find(c => c.clientId === targetClientId);

  if (!client) {
    console.error(`Client "${targetClientId}" not found. Available clients:`);
    for (const c of clients) {
      console.error(`  - ${c.clientId}`);
    }
    process.exit(1);
  }

  await runClientJob(client, { dryRun: true });
}

main().catch(err => {
  console.error('Dry run failed:', err);
  process.exit(1);
});
