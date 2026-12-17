import type { MetadataRoute } from 'next';

// Internal operations workspace: keep search engines from crawling or indexing any route.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      disallow: '/',
    },
  };
}
