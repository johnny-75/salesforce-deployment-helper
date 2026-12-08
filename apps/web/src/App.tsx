import { useQuery } from '@tanstack/react-query';

async function fetchHealth(): Promise<{ status: string }> {
  const res = await fetch('/api/health');
  if (!res.ok) throw new Error(`API returned ${res.status}`);
  return (await res.json()) as { status: string };
}

export function App() {
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth });

  return (
    <main className="mx-auto max-w-2xl p-8 font-sans">
      <h1 className="text-2xl font-semibold">Salesforce Prod Deployment Helper</h1>
      <p className="mt-2 text-slate-600">
        API status:{' '}
        {health.isPending
          ? 'checking…'
          : health.isError
            ? 'unreachable. Start it with `pnpm --filter @sfdh/api dev`.'
            : health.data.status}
      </p>
    </main>
  );
}
