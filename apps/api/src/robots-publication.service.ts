import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { validateRobotsFile } from './robots-policy';

export type RobotsTarget = { siteId: string; origin: string };
export type ServedRobots = { file: string; digest: string; testMode: boolean; fallback: boolean };
export const robotsDigest = (file: string) => createHash('sha256').update(file).digest('hex');

@Injectable()
export class RobotsPublicationService {
  read(target: RobotsTarget) {
    return this.request(target);
  }

  write(target: RobotsTarget, file: string, expected: string, operationId: string) {
    return this.request(target, { file, expected, operationId });
  }

  private async request(target: RobotsTarget, update?: { file: string; expected: string; operationId: string }): Promise<ServedRobots> {
    const unavailable = new ServiceUnavailableException('Не удалось проверить robots.txt на витрине.');
    const token = process.env.ADMIN_API_TOKEN;
    const url = URL.parse(process.env.STATIC_PUBLICATION_URL || '');
    if (!token || !url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw unavailable;
    }
    const headers: Record<string,string> = {
      'x-admin-token': token, 'x-site-id': target.siteId, 'x-site-origin': target.origin,
    };
    if (update) {
      headers['content-type'] = 'text/plain; charset=utf-8';
      headers['x-expected-digest'] = update.expected;
      headers['x-operation-id'] = update.operationId;
    }
    const response = await fetch(url.href.replace(/\/$/, '') + '/robots', {
      headers, method: update ? 'PUT' : 'GET', body: update?.file, redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if (response.status === 409) throw new ConflictException('Сайт, домен или файл изменился. Обновите данные редактора.');
    if (response.status !== 200) throw unavailable;
    const data = await response.json() as ServedRobots;
    if (typeof data.file !== 'string' || typeof data.testMode !== 'boolean' || typeof data.fallback !== 'boolean'
      || robotsDigest(data.file) !== data.digest || validateRobotsFile(data.file, target.origin).errors.length
      || (update && (data.fallback || data.file !== update.file))) throw unavailable;
    return data;
  }
}
