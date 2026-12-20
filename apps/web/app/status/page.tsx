import { fetchStatus } from '../../lib/status';

// Rendered on every request: the status must never be baked in at build time.
export const dynamic = 'force-dynamic';

export default async function Status() {
  const rows = await fetchStatus(process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001');
  return (
    <main className="health">
      <h1>SuperBaileys</h1>
      <h2>Status dos serviços</h2>
      <ul aria-label="status">
        {rows.map((row) => (
          <li key={row.name}>
            {row.name}
            <span className={row.state === 'ok' ? 'badge' : 'badge warn'}>{row.state}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}
