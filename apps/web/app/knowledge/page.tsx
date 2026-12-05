import { Suspense } from 'react';
import { KnowledgeCenter } from '../../components/knowledge/KnowledgeCenter';

export const dynamic = 'force-dynamic';

export default function KnowledgePage() {
  return (
    <Suspense>
      <KnowledgeCenter />
    </Suspense>
  );
}
