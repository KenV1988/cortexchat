import { Onboarding } from '../../components/system/Onboarding';

export const dynamic = 'force-dynamic';

/** The same guided setup, reopened from inside the application: starts at what was detected. */
export default function SetupPage() {
  return <Onboarding start="computer" />;
}
