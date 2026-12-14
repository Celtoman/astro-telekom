import { defaultRobotsRules, prepareRobots } from '../../../api/src/robots-policy';

export function GET({ site }: { site?: URL }) {
  const baseUrl = site?.origin || 'http://localhost:4321';
  return new Response(prepareRobots(defaultRobotsRules(), baseUrl).file, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
