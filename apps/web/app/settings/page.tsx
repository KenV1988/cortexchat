import { SettingsPage } from '../../components/settings/SettingsPage';

// Everything shown comes from the live runtime, not build-time state.
export const dynamic = 'force-dynamic';

export default function Page() {
  return <SettingsPage />;
}
