import { fetchStatus } from '../../lib/status';

// Rendered on every request: the status must never be baked in at build time.
export const dynamic = 'force-dynamic';

export default async function Status() {
  const rows = await fetchStatus(process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001');
  return (
    <main style={{ padding: '2rem' }}>
      <h1>SuperBaileys</h1>
      <ul aria-label="status">
        {rows.map((row) => (
          <li key={row.name} style={{ color: row.state === 'ok' ? 'green' : 'crimson' }}>
            {row.name}: {row.state}
          </li>
        ))}
      </ul>
    </main>
  );
}
