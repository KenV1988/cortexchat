import Link from 'next/link';
import { ModelManager } from '../../components/system/ModelManager';
import { SystemPanel } from '../../components/system/SystemPanel';
import { getProviders } from '../../lib/server/providers';

// Availability must reflect the live runtime, not build-time state.
export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const providers = getProviders();

  return (
    <div className="mx-auto w-full max-w-3xl overflow-y-auto p-6">
      <div className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold">Settings</h1>
        <Link href="/setup" className="text-xs text-[var(--accent)] underline">
          Run the setup check again
        </Link>
      </div>

      <section className="mt-6" id="performance">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Hardware and performance</h2>
        <div className="mt-2">
          <SystemPanel />
        </div>
      </section>

      <section className="mt-6" id="models">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Models</h2>
        <p className="mt-1 mb-2 text-xs text-[var(--text-muted)]">
          Models installed in Ollama appear here by themselves. Descriptions of known models come from <code>config/models.yaml</code>.
        </p>
        <ModelManager />
      </section>

      <section className="mt-6">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Providers</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          API keys are configured via environment variables (.env) on the server, never through this UI or the
          database — restart the app after changing them.
        </p>
        <table className="mt-2 w-full text-sm">
          <tbody>
            {[...providers.values()].map((p) => (
              <tr key={p.id} className="border-t border-[var(--border)]">
                <td className="py-1.5">{p.id}</td>
                <td className="py-1.5 text-right">
                  <span className={p.isConfigured() ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}>
                    {p.isConfigured() ? 'configured' : 'not configured'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="mt-6 mb-10">
        <h2 className="text-sm font-medium text-[var(--text-muted)]">Memory</h2>
        <p className="mt-1 mb-2 text-sm">
          <Link href="/memory" className="text-[var(--accent)] underline">
            Open the Memory Center
          </Link>{' '}
          to see, search, correct, pin, delete, export or import what cortexchat remembers, and to choose how memory behaves.{' '}
          <Link href="/projects" className="text-[var(--accent)] underline">
            Projects
          </Link>{' '}
          keep each project&apos;s memory together.
        </p>
      </section>
    </div>
  );
}
