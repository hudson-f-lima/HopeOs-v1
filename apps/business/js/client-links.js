import { clientPageUrl } from './public-links.js';
import { CLIENT_PUBLIC_URL } from './client-config.js';

export function urlCliente(page, { slug, token } = {}, loc = location) {
  return clientPageUrl(page, { location: loc, baseUrl: CLIENT_PUBLIC_URL, slug, token });
}
