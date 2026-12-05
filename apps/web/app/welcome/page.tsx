import { Onboarding } from '../../components/system/Onboarding';

export const dynamic = 'force-dynamic';

/** First run: the guided setup on its own, without the application's navigation. */
export default function WelcomePage() {
  return <Onboarding />;
}
