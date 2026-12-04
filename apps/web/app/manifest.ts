import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'CortexChat',
    short_name: 'CortexChat',
    description: 'A local-first personal AI assistant.',
    start_url: '/',
    display: 'standalone',
    background_color: '#181b20',
    theme_color: '#2f55d4',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}
