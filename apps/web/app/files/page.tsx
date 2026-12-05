import { Suspense } from 'react';
import { ArtifactCenter } from '../../components/knowledge/ArtifactCenter';

export const dynamic = 'force-dynamic';

export default function FilesPage() {
  return (
    <Suspense>
      <ArtifactCenter />
    </Suspense>
  );
}
