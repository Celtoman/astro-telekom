import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Generate the input to the digest-pinning step. The ordinary template stays
// protected for rehearsals. Fail closed if its expected structure has changed.
export function liveCompose(template) {
  const lines = template.replaceAll('\r\n', '\n').split('\n');
  const start = lines.indexOf('  web:');
  const end = lines.indexOf('  admin:');
  if (start < 0 || end <= start) throw new Error('Missing web/admin boundary');
  const web = lines.slice(start, end);
  const admin = lines.slice(end);
  const auth = '      - "traefik.http.middlewares.test-basic-auth.basicauth.users=${TEST_BASIC_AUTH_USERS:?Set TEST_BASIC_AUTH_USERS in Coolify}"';
  if (!admin.includes(auth) || !admin.includes('      - "coolify.traefik.middlewares=admin-security-headers,test-basic-auth"')
      || !admin.some(line => line.includes('admin-security-headers.headers.customresponseheaders.X-Robots-Tag=noindex'))) {
    throw new Error('Missing admin protection');
  }
  function replace(line, ...replacement) {
    const index = web.indexOf(line);
    if (index < 0 || index !== web.lastIndexOf(line)) throw new Error('Unexpected public protection settings');
    web.splice(index, 1, ...replacement);
  }
  replace('      PUBLIC_TEST_MODE: "true"', '      PUBLIC_TEST_MODE: "false"');
  replace('      - "traefik.http.middlewares.public-security-headers.headers.customresponseheaders.X-Robots-Tag=noindex, nofollow"');
  replace(auth);
  replace('      - "coolify.traefik.middlewares=public-security-headers,test-basic-auth"',
    '      - "coolify.traefik.middlewares=public-security-headers"');
  return [...lines.slice(0, start), ...web, ...admin].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(liveCompose(readFileSync(new URL('../docker-compose.coolify.yml', import.meta.url), 'utf8')));
}
